import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  access,
  cp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { withExclusiveFileLock } from "./exclusive-file-lock";

/**
 * A background service's own copy of a CLI and of the Node that runs it. It
 * keeps working when the npx cache it was started from is emptied, a global
 * install is upgraded under it, or a version manager removes that Node.
 */

export {
  type AcquiredExclusiveFileLock,
  acquireExclusiveFileLock,
  withExclusiveFileLock,
} from "./exclusive-file-lock";

const execFileAsync = promisify(execFile);
const RUNTIME_INSTALL_TIMEOUT_MS = 5 * 60_000;
const WINDOWS_RENAME_RETRY_DELAYS_MS = [50, 100, 200, 400, 500, 500, 500, 500, 500];

export interface PinnedRuntime {
  entrypoint: string;
  nodeArgs?: string[];
  nodeExecutable: string;
  version: string;
}

type NpmPathApi = Pick<typeof path, "basename" | "dirname" | "join">;
const MACOS_NODE_LIBRARY_PATTERN = /^libnode(?:\.\d+)*\.dylib$/;

const getLoadedSharedObjects = (): string[] => {
  const report = process.report?.getReport() as { sharedObjects?: unknown } | undefined;
  return Array.isArray(report?.sharedObjects)
    ? report.sharedObjects.filter((value): value is string => typeof value === "string")
    : [];
};

export const copyNodeRuntime = async (
  sourceNode: string,
  destinationNode: string,
  options: { loadedLibraries?: string[]; platform?: NodeJS.Platform } = {},
) => {
  const resolvedSourceNode = await realpath(sourceNode);
  const sourceDirectory = path.dirname(resolvedSourceNode);
  const destinationDirectory = path.dirname(destinationNode);
  await mkdir(destinationDirectory, { recursive: true });
  await cp(resolvedSourceNode, destinationNode, { dereference: true, force: true });
  if ((options.platform ?? process.platform) !== "darwin") return;

  const launcherDirectory = path.resolve(path.dirname(sourceNode));
  const companionDirectories = [
    ...new Set([
      launcherDirectory,
      path.resolve(launcherDirectory, "..", "lib"),
      sourceDirectory,
      path.resolve(sourceDirectory, "..", "lib"),
    ]),
  ];
  const companions = (
    await Promise.all(
      companionDirectories.map(async (directory) => ({
        directory,
        entries: await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
          if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
          throw error;
        }),
      })),
    )
  ).flatMap(({ directory, entries }) => entries.map((entry) => ({ directory, entry })));
  const companionFiles = new Map<string, string>();
  for (const library of options.loadedLibraries ?? getLoadedSharedObjects()) {
    const name = path.basename(library);
    if (MACOS_NODE_LIBRARY_PATTERN.test(name)) companionFiles.set(name, library);
  }
  for (const { directory, entry } of companions) {
    if (
      (entry.isFile() || entry.isSymbolicLink()) &&
      MACOS_NODE_LIBRARY_PATTERN.test(entry.name) &&
      !companionFiles.has(entry.name)
    ) {
      companionFiles.set(entry.name, path.join(directory, entry.name));
    }
  }
  await Promise.all(
    [...companionFiles].map(([name, source]) =>
      cp(source, path.join(destinationDirectory, name), {
        dereference: true,
        force: true,
      }),
    ),
  );
};

const isWindowsRenameContention = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  ["EACCES", "EBUSY", "EPERM"].includes(String(error.code));

export const renameStagedRuntime = async (
  source: string,
  destination: string,
  options: {
    platform?: NodeJS.Platform;
    renamePath?: (source: string, destination: string) => Promise<void>;
    wait?: (milliseconds: number) => Promise<void>;
  } = {},
) => {
  const platform = options.platform ?? process.platform;
  const renamePath = options.renamePath ?? rename;
  const wait =
    options.wait ??
    ((milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const delays = platform === "win32" ? WINDOWS_RENAME_RETRY_DELAYS_MS : [];
  for (let attempt = 0; ; attempt += 1) {
    try {
      await renamePath(source, destination);
      return;
    } catch (error) {
      const delay = delays[attempt];
      if (delay === undefined || !isWindowsRenameContention(error)) throw error;
      await wait(delay);
    }
  }
};

const exists = async (filePath: string) =>
  access(filePath)
    .then(() => true)
    .catch(() => false);

export const resolveNpmInvocation = async (
  options: {
    nodeExecutable?: string;
    npmExecPath?: string;
    pathApi?: NpmPathApi;
    pathExists?: (filePath: string) => Promise<boolean>;
    platform?: NodeJS.Platform;
  } = {},
) => {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return { argsPrefix: [] as string[], executable: "npm" };

  const nodeExecutable = options.nodeExecutable ?? process.execPath;
  const pathApi = options.pathApi ?? path;
  const pathExists = options.pathExists ?? exists;
  const candidates = [
    options.npmExecPath ?? process.env.npm_execpath,
    pathApi.join(pathApi.dirname(nodeExecutable), "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  for (const candidate of candidates) {
    if (!candidate || pathApi.basename(candidate).toLowerCase() !== "npm-cli.js") continue;
    if (await pathExists(candidate)) {
      return { argsPrefix: [candidate], executable: nodeExecutable };
    }
  }

  throw new Error(
    `Unable to locate npm-cli.js (node=${JSON.stringify(nodeExecutable)}, npm_execpath=${JSON.stringify(options.npmExecPath ?? process.env.npm_execpath ?? "")})`,
  );
};

export interface PinnedRuntimeOptions {
  /** Holds every installed version, one folder per platform and version. */
  root: string;
  version: string;
  /** Puts the CLI and its Node into an empty folder. */
  install: (directory: string) => Promise<PinnedRuntime>;
  /** A line `--help` prints. An install that does not say it is thrown away. */
  helpLine: string;
}

const readManifest = async (file: string, version: string): Promise<PinnedRuntime | null> => {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as PinnedRuntime;
    if (
      parsed.version !== version ||
      !(await exists(parsed.entrypoint)) ||
      !(await exists(parsed.nodeExecutable))
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

const validateRuntime = async (runtime: PinnedRuntime, helpLine: string) => {
  const { stdout } = await execFileAsync(
    runtime.nodeExecutable,
    [...(runtime.nodeArgs ?? []), runtime.entrypoint, "--help"],
    { timeout: 15_000, maxBuffer: 8 * 1024 * 1024 },
  );
  if (!stdout.includes(helpLine)) {
    throw new Error("The installed runtime failed its CLI validation");
  }
};

/** The installed runtime of this version, installing it first when it is not there yet. */
export async function ensurePinnedRuntime(options: PinnedRuntimeOptions): Promise<PinnedRuntime> {
  const { root, version } = options;
  const platformRoot = path.join(
    root,
    `${process.platform}-${process.arch}-node${process.versions.modules}`,
  );
  const finalDirectory = path.join(platformRoot, version);
  const manifest = path.join(finalDirectory, "runtime.json");
  const existing = await readManifest(manifest, version);
  if (existing) return existing;

  await mkdir(platformRoot, { recursive: true, mode: 0o700 });
  return withExclusiveFileLock(
    path.join(platformRoot, `install-${version}`),
    async () => {
      const installed = await readManifest(manifest, version);
      if (installed) return installed;
      const temporary = path.join(platformRoot, `.${version}.${randomUUID()}.tmp`);
      await rm(temporary, { recursive: true, force: true });
      try {
        const staged = await options.install(temporary);
        await validateRuntime(staged, options.helpLine);
        const rebased = {
          ...staged,
          entrypoint: path.join(finalDirectory, path.relative(temporary, staged.entrypoint)),
          nodeExecutable: path.join(
            finalDirectory,
            path.relative(temporary, staged.nodeExecutable),
          ),
        };
        await writeFile(
          path.join(temporary, "runtime.json"),
          `${JSON.stringify(rebased, null, 2)}\n`,
          { mode: 0o600 },
        );
        await rm(finalDirectory, { recursive: true, force: true });
        await renameStagedRuntime(temporary, finalDirectory);
        return rebased;
      } catch (error) {
        await rm(temporary, { recursive: true, force: true });
        throw error;
      }
    },
    { timeoutMs: RUNTIME_INSTALL_TIMEOUT_MS },
  );
}

/** Installs one version of a CLI from npm, together with a copy of the running Node. */
export async function installRuntimeFromNpm(
  directory: string,
  cli: {
    /** What npm installs, e.g. `name@1.2.3`. */
    spec: string;
    packageName: string;
    /** The script to start, inside the package. */
    entry: string;
    version: string;
  },
): Promise<PinnedRuntime> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const npm = await resolveNpmInvocation();
  await execFileAsync(
    npm.executable,
    [
      ...npm.argsPrefix,
      "install",
      "--ignore-scripts=false",
      "--no-audit",
      "--no-fund",
      "--omit=dev",
      "--prefix",
      directory,
      cli.spec,
    ],
    { env: process.env, timeout: RUNTIME_INSTALL_TIMEOUT_MS },
  );
  const entrypoint = path.join(
    directory,
    "node_modules",
    ...cli.packageName.split("/"),
    ...cli.entry.split("/"),
  );
  const nodeExecutable = path.join(directory, "node", path.basename(process.execPath));
  await copyNodeRuntime(process.execPath, nodeExecutable);
  if (!(await exists(entrypoint))) throw new Error(`Installed ${cli.spec} is incomplete`);
  return { entrypoint, nodeExecutable, version: cli.version };
}
