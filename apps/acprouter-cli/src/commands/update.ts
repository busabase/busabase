import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";
import spawn from "cross-spawn";
import { printError, printResult } from "../output";
import { CLI_PACKAGE_PATH, resolveCliVersion } from "../version";

const CLI = "@acprouter/cli";
const ALIAS = "acprouter";

interface Installation {
  manager: "pnpm" | "npm";
  scope: "local" | "global";
  cwd: string;
  manifest: string;
  name: string;
}

function isRegistryDependency(name: string, spec: unknown): boolean {
  if (typeof spec !== "string") return false;
  if (name === ALIAS) return spec === `npm:${CLI}` || spec.startsWith(`npm:${CLI}@`);
  // Registry tags and version ranges have no protocol or path separators.
  // Never replace a workspace, file, link, or Git dependency with a release.
  return !/[:/\\]/.test(spec);
}

/** Match the running package through pnpm's symlinks. Keep the public path to read after relinking. */
function findInstallation(): Installation | undefined {
  const current = realpathSync(CLI_PACKAGE_PATH);
  const launcher = process.argv[1] ?? "";
  const temporary = (path: string) =>
    path.split(sep).some((part) => part === "_npx" || part === "dlx");
  if (!current.split(sep).includes("node_modules") || temporary(current) || temporary(launcher)) {
    return;
  }

  const matches = (file: string) => existsSync(file) && realpathSync(file) === current;

  // Probe and update global installs from the same neutral directory. A random
  // project the user happens to be in must not choose the global registry.
  for (const manager of ["pnpm", "npm"] as const) {
    const cwd = homedir();
    const result = spawn.sync(manager, ["root", "-g"], { cwd, encoding: "utf8", timeout: 10_000 });
    if (result.status !== 0 || !isAbsolute(result.stdout.trim())) continue;
    const root = result.stdout.trim();
    let manifest = join(root, CLI, "package.json");
    // Newer pnpm versions isolate global packages under <root>/<group>/node_modules.
    // The shim passes the stable group link in argv, while import.meta.url resolves
    // into the shared store (which a local install may also use).
    if (manager === "pnpm" && launcher.startsWith(root + sep)) {
      const group = launcher.slice(root.length + 1).split(sep)[0];
      const grouped = join(root, group, "node_modules", CLI, "package.json");
      if (matches(grouped)) manifest = grouped;
    }
    if (matches(manifest)) return { manager, scope: "global", cwd, manifest, name: CLI };
  }

  for (let cwd = process.cwd(); ; cwd = dirname(cwd)) {
    const modules = join(cwd, "node_modules");
    const project = join(cwd, "package.json");
    const hasPnpm =
      existsSync(join(cwd, "pnpm-lock.yaml")) || existsSync(join(modules, ".modules.yaml"));
    const hasNpm = existsSync(join(cwd, "package-lock.json"));
    if (hasPnpm !== hasNpm && existsSync(project)) {
      for (const name of [CLI, ALIAS]) {
        const manifest = join(modules, name, "package.json");
        if (!matches(manifest)) continue;
        const pkg = JSON.parse(readFileSync(project, "utf8"));
        const spec = pkg.dependencies?.[name] ?? pkg.devDependencies?.[name];
        if (!isRegistryDependency(name, spec)) return;
        return { manager: hasPnpm ? "pnpm" : "npm", scope: "local", cwd, manifest, name };
      }
    }
    if (cwd === dirname(cwd)) return;
  }
}

function checkVersion(install?: Installation) {
  const manager = install?.manager ?? "npm";
  const result = spawn.sync(manager, ["view", `${CLI}@latest`, "version", "--json"], {
    cwd: install?.cwd ?? homedir(),
    encoding: "utf8",
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`Could not check ${CLI} with ${manager}. Check registry access.`);
  const latest = JSON.parse(result.stdout);
  if (typeof latest !== "string" || !latest) throw new Error(`No latest version for ${CLI}.`);
  const current = resolveCliVersion();
  return { current, latest, isLatest: current === latest };
}

export function runUpdate(options: { json?: boolean; check?: boolean }): void {
  try {
    const install = findInstallation();
    if (options.check) {
      printResult(checkVersion(install), options, ({ current, latest }) => [
        `Installed: ${current}`,
        `Latest: ${latest}`,
      ]);
      return;
    }
    if (!install) {
      throw new Error(
        "Cannot identify an installed CLI. Run update inside its project or install globally with pnpm add -g @acprouter/cli@latest. For one-off runs use npx @acprouter/cli@latest.",
      );
    }
    const { manager, scope, cwd, name, manifest } = install;
    // The unscoped package belongs to another publisher. Always spell out the alias target.
    const spec = name === ALIAS ? `${ALIAS}@npm:${CLI}@latest` : `${CLI}@latest`;
    const args = [manager === "pnpm" ? "add" : "install"];
    if (scope === "global") args.push("-g");
    args.push(spec, "--ignore-scripts");
    const result = spawn.sync(manager, args, { cwd, encoding: "utf8", timeout: 120_000 });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`${manager} update failed: ${result.stderr.trim() || result.stdout.trim()}`);
    }

    const { name: installed, version } = JSON.parse(readFileSync(manifest, "utf8"));
    if (installed !== CLI || typeof version !== "string" || !version) {
      throw new Error(`Could not verify the installed ${CLI} version after updating.`);
    }
    const prefix = scope === "global" ? "" : manager === "pnpm" ? "pnpm exec " : "npm exec -- ";
    printResult({ action: "updated", manager, scope, version }, options, () => [
      `Updated ${CLI} to ${version} (${manager}, ${scope}).`,
      `Run ${prefix}acprouter restart to apply the update to a running bridge.`,
    ]);
  } catch (error) {
    printError(error instanceof Error ? error.message : String(error), options);
    process.exitCode = 1;
  }
}
