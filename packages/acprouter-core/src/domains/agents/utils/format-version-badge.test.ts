import { describe, expect, it } from "vitest";
import { formatVersionBadge } from "./format-version-badge";

describe("formatVersionBadge", () => {
  it("prefixes a bare version with v", () => {
    expect(formatVersionBadge("0.2.7")).toBe("v0.2.7");
  });

  it("extracts the version from free-form --version output", () => {
    expect(formatVersionBadge("codex-cli 0.46.0")).toBe("v0.46.0");
    expect(formatVersionBadge("2.0.1 (Claude Code)")).toBe("v2.0.1");
  });

  it("does not double an existing v", () => {
    expect(formatVersionBadge("v1.4.0")).toBe("v1.4.0");
  });

  it("keeps pre-release suffixes", () => {
    expect(formatVersionBadge("kimi 1.0.0-beta.2")).toBe("v1.0.0-beta.2");
  });

  it("shows text without a version as reported", () => {
    expect(formatVersionBadge("nightly")).toBe("nightly");
  });
});
