import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * `busabase <command>` hands over to busabase-cli's `runCli` and then ends the process
 * itself. It used to call `process.exit()` directly, which silently cut every large piped
 * body. Runs the real bin in a child process, because the bug only exists between a real
 * pipe and a real exit. Only `runCli` is a stub, so the test needs neither a build nor a
 * server; the exit helper is the real one, straight from busabase-cli's source.
 */
const BODY_BYTES = 2 * 1024 * 1024;
const EXIT_CODE = 3;
const flushStdio = path.resolve(__dirname, "../../busabase-cli/src/flush-stdio.ts");

describe("busabase bin with piped output", () => {
  let pkgDir = "";

  beforeAll(async () => {
    pkgDir = await mkdtemp(path.join(os.tmpdir(), "busabase-bin-"));
    const cliDir = path.join(pkgDir, "node_modules", "busabase-cli");
    await mkdir(path.join(pkgDir, "bin"), { recursive: true });
    await mkdir(cliDir, { recursive: true });
    await copyFile(
      path.resolve(__dirname, "../bin/busabase.mjs"),
      path.join(pkgDir, "bin", "busabase.mjs"),
    );
    await writeFile(
      path.join(cliDir, "package.json"),
      JSON.stringify({ name: "busabase-cli", type: "module", exports: "./index.js" }),
    );
    await writeFile(
      path.join(cliDir, "index.js"),
      `export { exitAfterFlush } from ${JSON.stringify(pathToFileURL(flushStdio).href)};
export const checkForUpdate = async () => null;
export const runCli = async () => {
  process.stdout.write("x".repeat(${BODY_BYTES}));
  return ${EXIT_CODE};
};
`,
    );
  });

  afterAll(async () => {
    await rm(pkgDir, { recursive: true, force: true });
  });

  it("delivers the whole body to a slow reader and keeps the exit code", async () => {
    const child = spawn(
      process.execPath,
      [path.join(pkgDir, "bin", "busabase.mjs"), "records", "list"],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const closed = new Promise<number | null>((resolve) => child.on("close", resolve));

    // Let the pipe fill up before reading, the way a slow consumer does.
    await sleep(500);
    let received = 0;
    for await (const chunk of child.stdout) received += (chunk as Buffer).length;

    expect(received).toBe(BODY_BYTES);
    expect(await closed).toBe(EXIT_CODE);
  });
});
