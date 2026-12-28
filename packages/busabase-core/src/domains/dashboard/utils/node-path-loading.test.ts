import type { NodeVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import { unloadedPathFolders, visibleAncestorPath } from "./node-path-loading";

const folder = (id: string, children: NodeVO[] = [], hasChildren = children.length > 0): NodeVO =>
  ({ id, type: "folder", children, hasChildren }) as unknown as NodeVO;

/** root + two levels of a chain f1 > f2 > f3 …, as the root prefetch returns it. */
const prefetched = [folder("root", [folder("f1", [folder("f2", [], true)])])];

describe("unloadedPathFolders", () => {
  it("names every request a deep path needs, before any of them is back", () => {
    // Each request brings two levels, so f3 comes with f2 and f5 comes with f4.
    expect(unloadedPathFolders(prefetched, ["f1", "f2", "f3", "f4", "f5", "f6"])).toEqual([
      "f2",
      "f4",
      "f6",
    ]);
  });

  it("gives the same answer while the root request is still pending", () => {
    expect(unloadedPathFolders([], ["f1", "f2", "f3", "f4"])).toEqual(["f2", "f4"]);
  });

  it("asks for nothing the tree already holds", () => {
    expect(unloadedPathFolders(prefetched, [])).toEqual([]);
    expect(unloadedPathFolders(prefetched, ["f1"])).toEqual([]);
    const opened = [
      folder("root", [folder("f1", [folder("f2", [folder("f3", [folder("f4", [], true)])])])]),
    ];
    expect(unloadedPathFolders(opened, ["f1", "f2", "f3"])).toEqual([]);
    expect(unloadedPathFolders(opened, ["f1", "f2", "f3", "f4", "f5"])).toEqual(["f4"]);
  });

  it("does not ask for a folder the server says is empty", () => {
    const emptied = [folder("root", [folder("f1", [folder("f2")])])];
    expect(unloadedPathFolders(emptied, ["f1", "f2"])).toEqual([]);
  });
});

describe("visibleAncestorPath", () => {
  it("stops at the first folder the caller cannot see", () => {
    expect(
      visibleAncestorPath({
        ancestorIds: ["a", "secret", "c"],
        ancestors: [{ id: "a" }, { id: "c" }],
      }),
    ).toEqual(["a"]);
    expect(
      visibleAncestorPath({ ancestorIds: ["a", "b"], ancestors: [{ id: "a" }, { id: "b" }] }),
    ).toEqual(["a", "b"]);
  });

  it("is empty with no answer, or one from a server that does not send `ancestors`", () => {
    expect(visibleAncestorPath(undefined)).toEqual([]);
    expect(visibleAncestorPath({ ancestorIds: ["a", "b"] })).toEqual([]);
  });
});
