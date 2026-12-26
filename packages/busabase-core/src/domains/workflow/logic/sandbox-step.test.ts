import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const lock = vi.hoisted(() => ({
  value: null as { lockedEngines: string[]; planLabel: string } | null,
}));
const sandock = vi.hoisted(() => ({
  config: null as { baseUrl: string; apiKey: string } | null,
  create: vi.fn(),
  /** What the step wrote onto the machine, by path. */
  files: new Map<string, string>(),
}));

vi.mock("../../../context", () => ({
  resolveContextAirAppEngineLock: async () => lock.value,
}));
vi.mock("../../airapp/logic/sandock-runtime", () => ({
  resolveSandockConfig: () => sandock.config,
  sandockClient: () => ({
    sandbox: {
      create: sandock.create,
      start: async () => ({}),
      shell: async () => ({ data: { exitCode: 0 } }),
      delete: async () => ({}),
    },
    fs: {
      write: async (_sandboxId: string, path: string, content: string) => {
        sandock.files.set(path, content);
      },
    },
  }),
}));

const { parseSandboxPackages, startSandboxFunction } = await import("./sandbox-step");

const call = {
  stepId: "sign",
  code: "return 1",
  language: "javascript" as const,
  packages: "",
  input: {} as never,
  timeoutMs: 60_000,
  secrets: {},
};

describe("sandbox packages", () => {
  it("reads npm and pip specs separated by spaces, commas, or new lines", () => {
    expect(parseSandboxPackages("dayjs, lodash@4\n@wecom/crypto  requests==2.32.3")).toEqual([
      "dayjs",
      "lodash@4",
      "@wecom/crypto",
      "requests==2.32.3",
    ]);
    expect(parseSandboxPackages("  ")).toEqual([]);
  });

  it("names a spec that is not a package instead of passing it to a shell", () => {
    expect(() => parseSandboxPackages("dayjs; rm -rf /")).toThrow('"dayjs;" is not a package name');
    expect(() => parseSandboxPackages("$(curl evil)")).toThrow("is not a package name");
    expect(() => parseSandboxPackages("`id`")).toThrow("is not a package name");
  });

  it("caps how many packages one step installs", () => {
    const many = Array.from({ length: 31 }, (_, i) => `pkg${i}`).join(" ");
    expect(() => parseSandboxPackages(many)).toThrow("at most 30 packages");
  });
});

describe("who may have a sandbox", () => {
  beforeEach(() => {
    lock.value = null;
    sandock.config = { baseUrl: "https://sandock.example", apiKey: "key" };
    sandock.create.mockReset();
    sandock.create.mockRejectedValue(new Error("provisioning reached"));
  });

  it("refuses on a server with no Sandock, before anything is provisioned", async () => {
    sandock.config = null;
    await expect(startSandboxFunction(call)).rejects.toThrow("has no sandbox configured");
    expect(sandock.create).not.toHaveBeenCalled();
  });

  it("refuses a space whose plan leaves the remote engine out, naming the plan", async () => {
    lock.value = { lockedEngines: ["remote", "site"], planLabel: "Plus" };
    await expect(startSandboxFunction(call)).rejects.toThrow(
      "Running code in a sandbox needs the Plus plan.",
    );
    expect(sandock.create).not.toHaveBeenCalled();
  });

  it("provisions when the plan locks only other engines", async () => {
    lock.value = { lockedEngines: ["site"], planLabel: "Plus" };
    await expect(startSandboxFunction(call)).rejects.toThrow("provisioning reached");
    expect(sandock.create).toHaveBeenCalledTimes(1);
  });

  it("checks the packages before provisioning", async () => {
    await expect(startSandboxFunction({ ...call, packages: "a;b" })).rejects.toThrow(
      "is not a package name",
    );
    expect(sandock.create).not.toHaveBeenCalled();
  });
});

describe("Vault items on the machine", () => {
  const SECRET = "test-secret-sandbox-0a1b2c3d";
  const run = promisify(execFile);

  beforeEach(() => {
    lock.value = null;
    sandock.config = { baseUrl: "https://sandock.example", apiKey: "key" };
    sandock.files.clear();
    sandock.create.mockReset();
    sandock.create.mockResolvedValue({ data: { id: "sbx_1" } });
  });

  /** Lay the files the step wrote out in a directory, as the machine has them. */
  const layOut = (python: boolean) => {
    const dir = mkdtempSync(join(tmpdir(), "busabase-sandbox-step-"));
    writeFileSync(join(dir, "package.json"), '{"private":true,"type":"module"}');
    for (const [path, content] of sandock.files) {
      const name = path.split("/").at(-1) ?? path;
      // The Python runner names its directory; point it at this one.
      const text = python && name === "main.py" ? content.replace("/workspace/step", dir) : content;
      writeFileSync(join(dir, name), text);
    }
    return dir;
  };

  it("writes them apart from the input; the JavaScript runner reads, deletes and masks them", async () => {
    await startSandboxFunction({
      ...call,
      code: "console.log('using', secrets.API_KEY); return { auth: 'Bearer ' + secrets.API_KEY };",
      input: { payload: { note: "hello" } } as never,
      secrets: { API_KEY: SECRET },
    });
    expect(sandock.files.get("/workspace/step/input.json")).not.toContain(SECRET);
    expect(JSON.parse(sandock.files.get("/workspace/step/secrets.json") ?? "")).toEqual({
      API_KEY: SECRET,
    });

    const dir = layOut(false);
    try {
      await run(process.execPath, [join(dir, "main.mjs")], { cwd: dir });
      const result = readFileSync(join(dir, "result.json"), "utf8");
      expect(JSON.parse(result)).toEqual({
        ok: true,
        result: { auth: "Bearer ••••" },
        logs: "using ••••",
      });
      expect(result).not.toContain(SECRET);
      expect(existsSync(join(dir, "secrets.json"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the Python runner gives them to the code as secrets and masks its error too", async () => {
    await startSandboxFunction({
      ...call,
      language: "python",
      code: "print('using', secrets['API_KEY'])\nraise ValueError('rejected ' + secrets['API_KEY'])",
      secrets: { API_KEY: SECRET },
    });

    const dir = layOut(true);
    try {
      await run("python3", [join(dir, "main.py")], { cwd: dir });
      const result = readFileSync(join(dir, "result.json"), "utf8");
      expect(JSON.parse(result)).toEqual({
        ok: false,
        error: "ValueError: rejected ••••",
        logs: "using ••••\n",
      });
      expect(result).not.toContain(SECRET);
      expect(existsSync(join(dir, "secrets.json"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
