import { describe, expect, it } from "vitest";
import { docBodyLeadsWithTitle } from "./leading-title";

describe("docBodyLeadsWithTitle", () => {
  it("matches a leading H1 that repeats the node name", () => {
    expect(docBodyLeadsWithTitle("# Agent Operating Guide\n\nBody", "Agent Operating Guide")).toBe(
      true,
    );
  });

  it("ignores blank lines, a BOM, case, extra spaces and a closing hash run", () => {
    expect(
      docBodyLeadsWithTitle("﻿\n\n#  agent   operating guide ##\n", "Agent Operating Guide"),
    ).toBe(true);
  });

  it("keeps the page title for a different heading, a lower level, or prose", () => {
    expect(docBodyLeadsWithTitle("# Something else\n", "Agent Operating Guide")).toBe(false);
    expect(docBodyLeadsWithTitle("## Agent Operating Guide\n", "Agent Operating Guide")).toBe(
      false,
    );
    expect(docBodyLeadsWithTitle("Intro\n# Agent Operating Guide", "Agent Operating Guide")).toBe(
      false,
    );
    expect(docBodyLeadsWithTitle("#Agent Operating Guide", "Agent Operating Guide")).toBe(false);
  });

  it("never hides the title for an empty body or name", () => {
    expect(docBodyLeadsWithTitle("", "Agent Operating Guide")).toBe(false);
    expect(docBodyLeadsWithTitle("# \n", "")).toBe(false);
  });
});
