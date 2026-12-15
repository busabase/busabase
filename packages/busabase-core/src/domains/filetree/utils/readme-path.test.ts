import { describe, expect, it } from "vitest";
import { findRootReadme } from "./readme-path";

describe("findRootReadme", () => {
  it("returns null when the skill has no root readme", () => {
    expect(findRootReadme(["SKILL.md", "scripts/run.sh"])).toBeNull();
  });

  it("finds a root README.md", () => {
    expect(findRootReadme(["SKILL.md", "README.md"])).toEqual({
      path: "README.md",
      format: "markdown",
    });
  });

  it("prefers README.html over README.md", () => {
    expect(findRootReadme(["README.md", "SKILL.md", "README.html"])).toEqual({
      path: "README.html",
      format: "html",
    });
  });

  it("matches case-insensitively and keeps the stored path", () => {
    expect(findRootReadme(["Readme.md"])).toEqual({ path: "Readme.md", format: "markdown" });
  });

  it("ignores readmes inside subfolders", () => {
    expect(findRootReadme(["SKILL.md", "references/README.md"])).toBeNull();
  });
});
