import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writePackageFiles } from "./layout-write";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("writePackageFiles with clean", () => {
  it("drops a README.html the Skill node no longer has, and leaves the repository README.md", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "busabase-clean-"));
    dirs.push(outDir);
    await writeFile(join(outDir, "README.html"), "<h1>stale overview</h1>");
    await writeFile(join(outDir, "README.md"), "# Repository page\n");
    await mkdir(join(outDir, "references"));
    await writeFile(join(outDir, "references", "old.md"), "# old\n");

    await writePackageFiles(new Map([["SKILL.md", Buffer.from("# Skill\n")]]), outDir, {
      clean: true,
    });

    expect(existsSync(join(outDir, "README.html"))).toBe(false);
    expect(existsSync(join(outDir, "references"))).toBe(false);
    expect(existsSync(join(outDir, "README.md"))).toBe(true);
    expect(existsSync(join(outDir, "SKILL.md"))).toBe(true);
  });
});
