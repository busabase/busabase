import { describe, expect, it } from "vitest";
import { joinVersions } from "./drafts-version";

describe("joinVersions", () => {
  it("is the version all of them were read at", () => {
    expect(joinVersions(["a"])).toBe("a");
    expect(joinVersions(["a", "a"])).toBe("a");
  });

  it("is nothing while one is not here yet", () => {
    expect(joinVersions(["a", undefined])).toBeNull();
    expect(joinVersions([null])).toBeNull();
  });

  it("is none of them when they were read at different states", () => {
    expect(["a", "b"]).not.toContain(joinVersions(["a", "b"]));
    expect(joinVersions(Array.from({ length: 9 }, (_, n) => `${n}`.repeat(16)))).toHaveLength(80);
  });
});
