import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runUpdate } from "./update";

const { version, spawn } = vi.hoisted(() => ({
  version: { CLI_PACKAGE_PATH: "", resolveCliVersion: () => "0.2.7" },
  spawn: vi.fn(),
}));
vi.mock("../version", () => version);
vi.mock("cross-spawn", () => ({ default: { sync: spawn } }));

describe("acprouter update", () => {
  let project: string;
  const exitCode = process.exitCode;
  const argv = process.argv;

  function install(dir: string, release = "0.2.7") {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "package.json");
    writeFileSync(file, JSON.stringify({ name: "@acprouter/cli", version: release }));
    return file;
  }

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), "acprouter-update-"));
    vi.spyOn(process, "cwd").mockReturnValue(join(project, "subdir"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    spawn.mockReturnValue({ status: 1, stderr: "not found" });
  });

  afterEach(() => {
    process.exitCode = exitCode;
    process.argv = argv;
    vi.restoreAllMocks();
    spawn.mockReset();
    rmSync(project, { recursive: true, force: true });
  });

  it.each([
    ["pnpm", "add"],
    ["npm", "install"],
  ])("uses the matching %s global root outside the current project", (manager, command) => {
    const root = join(project, "global", "node_modules");
    version.CLI_PACKAGE_PATH = install(join(root, "@acprouter/cli"));
    spawn.mockImplementation((tool, args) => ({
      status: 0,
      stdout: tool === manager && args[0] === "root" ? root : "",
    }));

    runUpdate({ json: true });
    expect(spawn).toHaveBeenLastCalledWith(
      manager,
      [command, "-g", "@acprouter/cli@latest", "--ignore-scripts"],
      expect.objectContaining({ cwd: homedir() }),
    );
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"scope": "global"'));
  });

  it("recognizes an isolated pnpm global install through its launcher", () => {
    const root = join(project, "global", "v11");
    const pkg = join(root, "group", "node_modules/@acprouter/cli");
    version.CLI_PACKAGE_PATH = install(join(project, "store", "node_modules/@acprouter/cli"));
    mkdirSync(dirname(pkg), { recursive: true });
    symlinkSync(dirname(version.CLI_PACKAGE_PATH), pkg, "junction");
    process.argv = ["node", join(pkg, "bin/acprouter.mjs")];
    spawn.mockReturnValueOnce({ status: 0, stdout: root }).mockReturnValueOnce({ status: 0 });

    runUpdate({ json: true });
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"scope": "global"'));
  });

  it.each([
    ["@acprouter/cli", "^0.2.7", "@acprouter/cli@latest"],
    ["acprouter", "npm:@acprouter/cli@^0.2.7", "acprouter@npm:@acprouter/cli@latest"],
  ])(
    "updates a direct pnpm dependency named %s and reads the relinked version",
    (name, spec, target) => {
      const modules = join(project, "node_modules");
      const oldDir = join(modules, ".pnpm", "old", "node_modules/@acprouter/cli");
      const newDir = join(modules, ".pnpm", "new", "node_modules/@acprouter/cli");
      version.CLI_PACKAGE_PATH = install(oldDir);
      install(newDir, "0.3.0");
      mkdirSync(join(modules, "@acprouter"), { recursive: true });
      const link = join(modules, name);
      symlinkSync(oldDir, link, "junction");
      writeFileSync(
        join(project, "package.json"),
        JSON.stringify({ devDependencies: { [name]: spec } }),
      );
      writeFileSync(join(project, "pnpm-lock.yaml"), "");
      spawn.mockImplementation((_tool, args) => {
        if (args[0] === "root") return { status: 1 };
        unlinkSync(link);
        symlinkSync(newDir, link, "junction");
        return { status: 0 };
      });

      runUpdate({ json: true });
      expect(spawn).toHaveBeenLastCalledWith(
        "pnpm",
        ["add", target, "--ignore-scripts"],
        expect.objectContaining({ cwd: project }),
      );
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"version": "0.3.0"'));
    },
  );

  it.each(["src", "_npx/id/node_modules/@acprouter/cli", "dlx/id/node_modules/@acprouter/cli"])(
    "leaves temporary and source installs alone (%s)",
    (dir) => {
      version.CLI_PACKAGE_PATH = install(join(project, dir));
      runUpdate({ json: true });
      expect(spawn).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("npx @acprouter/cli@latest"),
      );
    },
  );

  it("skips a dlx launcher even if the package resolves into a shared store", () => {
    version.CLI_PACKAGE_PATH = install(join(project, "store", "node_modules/@acprouter/cli"));
    process.argv = ["node", join(project, "dlx/id/node_modules/@acprouter/cli/bin/acprouter.mjs")];
    runUpdate({});
    expect(spawn).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it.each([
    { reason: "competing lockfiles", spec: "^0.2.7", mixedLocks: true },
    { reason: "an unrelated invocation directory", spec: "^0.2.7", otherCopy: true },
    { reason: "an undeclared transitive dependency", spec: undefined },
    { reason: "a local tarball", spec: "file:../cli.tgz" },
    { reason: "a workspace package", spec: "workspace:*" },
    { reason: "a linked checkout", spec: "link:../cli" },
  ])("refuses to rewrite a project with $reason", ({ mixedLocks, otherCopy, spec }) => {
    version.CLI_PACKAGE_PATH = install(join(project, "node_modules/@acprouter/cli"));
    writeFileSync(
      join(project, "package.json"),
      JSON.stringify({ dependencies: { "@acprouter/cli": spec } }),
    );
    writeFileSync(join(project, "pnpm-lock.yaml"), "");
    if (mixedLocks) writeFileSync(join(project, "package-lock.json"), "{}");
    if (otherCopy) {
      version.CLI_PACKAGE_PATH = install(join(project, "other/node_modules/@acprouter/cli"));
    }
    runUpdate({});
    expect(spawn.mock.calls.every(([, args]) => args[0] === "root")).toBe(true);
    expect(process.exitCode).toBe(1);
  });

  it("only queries the official package when checking an update", () => {
    const root = join(project, "global/node_modules");
    version.CLI_PACKAGE_PATH = install(join(root, "@acprouter/cli"));
    spawn
      .mockReturnValueOnce({ status: 0, stdout: root })
      .mockReturnValueOnce({ status: 0, stdout: '"0.3.0"' });
    runUpdate({ check: true, json: true });
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn).toHaveBeenLastCalledWith(
      "pnpm",
      ["view", "@acprouter/cli@latest", "version", "--json"],
      expect.objectContaining({ cwd: homedir() }),
    );
    expect(JSON.parse(vi.mocked(console.log).mock.calls[0][0])).toEqual({
      current: "0.2.7",
      latest: "0.3.0",
      isLatest: false,
    });
  });

  it("reports a failed registry query without falling back to installation", () => {
    version.CLI_PACKAGE_PATH = install(join(project, "_npx/id/node_modules/@acprouter/cli"));
    runUpdate({ check: true, json: true });
    expect(process.exitCode).toBe(1);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("registry access"));
  });

  it("reports a package manager failure as JSON without claiming success", () => {
    const root = join(project, "global", "node_modules");
    version.CLI_PACKAGE_PATH = install(join(root, "@acprouter/cli"));
    spawn.mockReturnValueOnce({ status: 0, stdout: root });
    spawn.mockReturnValue({ status: 1, stderr: "network error" });
    runUpdate({ json: true });
    expect(process.exitCode).toBe(1);
    expect(console.log).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('"error": "pnpm update failed: network error"'),
    );
  });

  it("checks the installed package identity before reporting success", () => {
    const root = join(project, "global", "node_modules");
    version.CLI_PACKAGE_PATH = install(join(root, "@acprouter/cli"));
    spawn.mockReturnValueOnce({ status: 0, stdout: root }).mockImplementationOnce(() => {
      writeFileSync(version.CLI_PACKAGE_PATH, '{"name":"unexpected","version":"1.0.0"}');
      return { status: 0 };
    });
    runUpdate({ json: true });
    expect(process.exitCode).toBe(1);
    expect(console.log).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Could not verify"));
  });
});
