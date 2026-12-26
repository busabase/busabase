import type { Command } from "commander";
import { describe, expect, it } from "vitest";
import { INDEX_INTERNAL, INDEX_OMITTED } from "./help-index";
import { buildProgram, HELP, HELP_ALL } from "./run";

/** Command names a root help lists, e.g. `nodes create`. */
const indexed = (help: string): Set<string> =>
  new Set(
    help
      .split("\n")
      .map((line) => /^ {2}([a-z][a-z0-9-]*(?: [a-z][a-z0-9-]*)?)(?: |$)/.exec(line)?.[1])
      .filter((name): name is string => Boolean(name)),
  );

const find = (path: string): Command | undefined =>
  path
    .split(" ")
    .reduce<Command | undefined>(
      (parent, name) => parent?.commands.find((c) => c.name() === name),
      buildProgram(),
    );

const shown = indexed(HELP);
const all = indexed(HELP_ALL);
const leftOut = [...Object.keys(INDEX_OMITTED), ...INDEX_INTERNAL];

describe("the short root help", () => {
  // Builds the whole program once per path: seconds of work, so a busy runner needs more than 5s.
  it(
    "leaves out only commands that exist, still run, and are in --help-all",
    {
      timeout: 30_000,
    },
    () => {
      expect(leftOut.filter((path) => !find(path))).toEqual([]);
      expect(leftOut.filter((path) => !all.has(path))).toEqual([]);
      expect(leftOut.filter((path) => shown.has(path))).toEqual([]);
    },
  );

  it("points every left-out command at one the short help does list", () => {
    const dangling = Object.entries(INDEX_OMITTED).filter(([, instead]) => !shown.has(instead));
    expect(dangling).toEqual([]);
  });

  it("still lists a left-out command in its own group's help", () => {
    const skills = find("skills")?.helpInformation() ?? "";
    for (const leaf of ["read-file", "files", "get", "create"]) expect(skills).toContain(leaf);
  });

  it("keeps a runnable command whose subcommands are all left out", () => {
    // `install <source>` runs on its own; its two endpoint leaves are left out.
    expect(shown.has("install")).toBe(true);
  });

  it("shows required flags, and marks that there are optional ones", () => {
    const line = HELP.split("\n").find((l) => l.startsWith("  nodes rename ")) ?? "";
    expect(line).toContain("--node-id <id> […]");
    expect(line).not.toContain("--slug");
    expect(HELP_ALL).toContain("nodes rename --node-id <id> [--name <text>]");
  });

  it("stays short enough to read", () => {
    // 51 KB before this list existed. Growing past this means new endpoints arrived:
    // add the ones that duplicate a listed command to help-index.ts, or raise it knowingly.
    expect(Buffer.byteLength(HELP)).toBeLessThan(28_000);
  });
});
