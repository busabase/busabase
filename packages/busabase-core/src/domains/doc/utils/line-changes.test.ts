import { describe, expect, it } from "vitest";
import { compareLines, foldUnchanged } from "./line-changes";

const shown = (before: string, after: string) =>
  compareLines(before, after).map(
    ({ kind, text }) => `${{ same: " ", removed: "-", added: "+" }[kind]}${text}`,
  );

describe("the lines that changed", () => {
  it("shows the old line above the new one and leaves the rest alone", () => {
    expect(shown("Poster\nCake 98\nUntil Jan 15\n", "Poster\nCake 108\nUntil Jan 15\n")).toEqual([
      " Poster",
      "-Cake 98",
      "+Cake 108",
      " Until Jan 15",
    ]);
  });

  it("finds lines added and removed in different places", () => {
    expect(shown("a\nb\nc\nd", "a\nx\nb\nd")).toEqual([" a", "+x", " b", "-c", " d"]);
  });

  it("does not mistake a repeated line for a moved one", () => {
    expect(shown("a\na", "a\na\na")).toEqual([" a", " a", "+a"]);
  });

  it("handles an empty side and ignores how lines end", () => {
    expect(shown("", "a\n")).toEqual(["+a"]);
    expect(shown("a", "")).toEqual(["-a"]);
    expect(shown("a\r\nb\r\n", "a\nb")).toEqual([" a", " b"]);
  });

  it("puts every line of both texts back together", () => {
    const before = Array.from({ length: 60 }, (_, index) => `${(index * 7) % 11}`);
    const after = Array.from({ length: 50 }, (_, index) => `${(index * 5) % 9}`);
    const lines = compareLines(before.join("\n"), after.join("\n"));
    const side = (without: string) =>
      lines.filter(({ kind }) => kind !== without).map(({ text }) => text);
    expect(side("added")).toEqual(before);
    expect(side("removed")).toEqual(after);
  });

  it("stays quick when two huge texts have nothing in common", () => {
    const text = (word: string) => Array.from({ length: 9000 }, (_, i) => word + i).join("\n");
    const started = performance.now();
    expect(compareLines(text("a"), text("b"))).toHaveLength(18_000);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("folds what is far from a change", () => {
    const before = Array.from({ length: 20 }, (_, index) => `line ${index}`);
    const after = before.with(10, "new");
    const folded = foldUnchanged(compareLines(before.join("\n"), after.join("\n")));
    expect(folded.at(0)).toEqual({ kind: "folded", count: 8 });
    expect(folded.at(-1)).toEqual({ kind: "folded", count: 7 });
    expect(folded).toHaveLength(8);
  });
});
