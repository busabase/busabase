import type { UnifiedGrepResultVO } from "busabase-contract/contract/grep-schemas";
import { expect, it } from "vitest";
import { groupFileMatches } from "../src/logic/group-file-matches";

const hit = {
  source: "files" as const,
  assetId: "a",
  fileName: "test",
  drivePath: "/test",
  line: 2,
  column: 1,
  before: [""],
  text: "aa",
  after: ["bb"],
};
const result: UnifiedGrepResultVO = {
  matches: [hit, { ...hit, drivePath: "/other" }, { ...hit, column: 2 }],
  truncated: true,
  coverage: {
    files: { scanned: 2, missing: ["x"], stale: [], unsearchable: 0, errored: [], notReached: 1 },
    nodes: { scanned: 0, errored: [], notReached: 0 },
    records: { scanned: 0, errored: [], notReached: 0 },
  },
};

it("keeps order across mounts, blank lines, coverage and truncation", () => {
  const encoded = groupFileMatches(result);
  expect(encoded.groups).toHaveLength(2);
  const { groups, ...rest }: UnifiedGrepResultVO = JSON.parse(JSON.stringify(encoded));
  for (const { hits, lines, ...meta } of groups ?? []) {
    const read = (n: number) => {
      const value = lines[n];
      if (value === undefined) throw new Error(`Missing line ${n}`);
      return value;
    };
    for (const [index, line, column, before, after] of hits) {
      rest.matches[index] = {
        ...meta,
        line,
        column,
        text: read(line),
        before: Array.from({ length: before }, (_, i) => read(line - before + i)),
        after: Array.from({ length: after }, (_, i) => read(line + 1 + i)),
      };
    }
  }
  expect(rest).toEqual(result);
});

it("falls back for conflicting lines, mixed sources or no savings", () => {
  const cases: UnifiedGrepResultVO["matches"][] = [
    [],
    [hit],
    [hit, { ...hit, text: "conflict" }],
    [hit, { ...hit, source: "records", baseId: "b", baseSlug: "s", recordId: "r", fieldSlug: "f" }],
    [hit, { ...hit, drivePath: "/other" }],
  ];
  for (const matches of cases) {
    const flat = { ...result, matches };
    expect(groupFileMatches(flat)).toBe(flat);
  }
});
