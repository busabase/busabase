import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensurePinnedRuntime, type PinnedRuntime } from "./pinned-runtime";

describe("a background service's own copy of a CLI", () => {
  let root: string;
  let installs: number;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "pinned-runtime-"));
    installs = 0;
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const installing =
    (help: string, version = "1.0.0") =>
    async (directory: string): Promise<PinnedRuntime> => {
      installs += 1;
      mkdirSync(directory, { recursive: true });
      const entrypoint = path.join(directory, "cli.mjs");
      writeFileSync(entrypoint, `console.log(${JSON.stringify(help)});`);
      return { entrypoint, nodeExecutable: process.execPath, version };
    };
  const leftovers = () =>
    readdirSync(root).flatMap((platform) =>
      readdirSync(path.join(root, platform)).filter((name) => name.endsWith(".tmp")),
    );

  it("installs a version once and reuses it", async () => {
    const options = {
      root,
      version: "1.0.0",
      helpLine: "Usage: example",
      install: installing("Usage: example"),
    };
    const first = await ensurePinnedRuntime(options);
    expect(existsSync(first.entrypoint)).toBe(true);
    expect(first.entrypoint).toContain(`${path.sep}1.0.0${path.sep}`);
    expect(await ensurePinnedRuntime(options)).toEqual(first);
    expect(installs).toBe(1);

    // A newer version gets a folder of its own, and the running one stays.
    const next = await ensurePinnedRuntime({
      ...options,
      version: "1.1.0",
      install: installing("Usage: example", "1.1.0"),
    });
    expect(next.entrypoint).toContain(`${path.sep}1.1.0${path.sep}`);
    expect(existsSync(first.entrypoint)).toBe(true);
  });

  it("installs again when the copy was emptied", async () => {
    const options = {
      root,
      version: "1.0.0",
      helpLine: "Usage: example",
      install: installing("Usage: example"),
    };
    const first = await ensurePinnedRuntime(options);
    rmSync(first.entrypoint);
    expect(existsSync((await ensurePinnedRuntime(options)).entrypoint)).toBe(true);
    expect(installs).toBe(2);
  });

  it("throws away a copy that does not start, and the next try can succeed", async () => {
    const options = { root, version: "1.0.0", helpLine: "Usage: example" };
    await expect(
      ensurePinnedRuntime({ ...options, install: installing("something else") }),
    ).rejects.toThrow("failed its CLI validation");
    expect(leftovers()).toEqual([]);
    const runtime = await ensurePinnedRuntime({
      ...options,
      install: installing("Usage: example"),
    });
    expect(existsSync(runtime.entrypoint)).toBe(true);
  });

  it("lets two starts at the same moment share one install", async () => {
    const options = {
      root,
      version: "1.0.0",
      helpLine: "Usage: example",
      install: installing("Usage: example"),
    };
    const [a, b] = await Promise.all([ensurePinnedRuntime(options), ensurePinnedRuntime(options)]);
    expect(a).toEqual(b);
    expect(installs).toBe(1);
  });
});
