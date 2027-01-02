import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeFolderGuide } from "./folder-guide";
import { defaultFolder } from "./store";

const originalHome = process.env.HOME;
const SERVER = "https://busabase.com";
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "busabase-folder-guide-"));
  process.env.HOME = home;
  mkdirSync(defaultFolder());
});

afterEach(() => {
  process.env.HOME = originalHome;
  rmSync(home, { recursive: true, force: true });
});

const read = (name: string) => readFileSync(join(defaultFolder(), name), "utf8");

describe("the guide in the agents' own folder", () => {
  it("is there under every name an agent looks for, with where links go", () => {
    writeFolderGuide(defaultFolder(), [SERVER]);
    expect(readdirSync(defaultFolder()).sort()).toEqual(["AGENTS.md", "CLAUDE.md", "GEMINI.md"]);
    expect(read("AGENTS.md")).toContain(`${SERVER}/dashboard/`);
    expect(read("CLAUDE.md")).toBe(read("AGENTS.md"));
  });

  it("names no address when the computer is connected to several", () => {
    writeFolderGuide(defaultFolder(), [SERVER, "https://busabase.example.com"]);
    expect(read("AGENTS.md")).not.toContain("https://");
  });

  it("brings its own older text up to date", () => {
    writeFolderGuide(defaultFolder(), [SERVER, "https://busabase.example.com"]);
    writeFolderGuide(defaultFolder(), [SERVER]);
    expect(read("AGENTS.md")).toContain(SERVER);
  });

  it("leaves a file the person wrote alone", () => {
    writeFileSync(join(defaultFolder(), "CLAUDE.md"), "# My rules\n");
    writeFolderGuide(defaultFolder(), [SERVER]);
    expect(read("CLAUDE.md")).toBe("# My rules\n");
    expect(read("AGENTS.md")).toContain(SERVER);
  });

  it("writes nothing in a folder the person chose", () => {
    const project = join(home, "project");
    mkdirSync(project);
    writeFolderGuide(project, [SERVER]);
    expect(readdirSync(project)).toEqual([]);
  });
});
