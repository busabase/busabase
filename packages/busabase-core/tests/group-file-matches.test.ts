import {
  expandGrepGroups,
  type UnifiedGrepResultVO,
} from "busabase-contract/contract/grep-schemas";
import { describe, expect, it } from "vitest";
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
const record = {
  source: "records" as const,
  baseId: "b",
  baseSlug: "s",
  recordId: "r",
  fieldSlug: "f",
  line: 1,
  column: 1,
  before: [],
  text: "aa",
  after: [],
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
/** Several hits in one file with shared context — the case grouping exists for. */
const longFile = (assetId: string, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    ...hit,
    assetId,
    drivePath: `/${assetId}`,
    line: 10 + i,
    before: [`line ${9 + i}`],
    text: `line ${10 + i}`,
    after: [`line ${11 + i}`],
  }));
/** What a client sees: the JSON on the wire, expanded back to the flat list. */
const roundTrip = (encoded: UnifiedGrepResultVO) => {
  const wire: UnifiedGrepResultVO = JSON.parse(JSON.stringify(encoded));
  const { groups: _groups, ...rest } = wire;
  return { ...rest, matches: expandGrepGroups(wire) };
};

it("keeps order across mounts, blank lines, coverage and truncation", () => {
  const encoded = groupFileMatches(result);
  expect(encoded.groups?.map((group) => group.drivePath)).toEqual(["/test", "/other"]);
  expect(encoded.matches).toEqual([]);
  expect(roundTrip(encoded)).toEqual(result);
});

describe("groups file hits apart from other sources", () => {
  it("groups the files and keeps other sources in matches, in their original places", () => {
    const flat = {
      ...result,
      matches: [...longFile("a", 3), record, ...longFile("c", 3), { ...record, recordId: "r2" }],
    };
    const encoded = groupFileMatches(flat);
    expect(encoded.groups?.map((group) => group.assetId)).toEqual(["a", "c"]);
    expect(encoded.matches).toEqual([record, { ...record, recordId: "r2" }]);
    expect(roundTrip(encoded)).toEqual(flat);
  });

  it("never splits file hits: one file whose lines disagree keeps every file flat", () => {
    const [first, ...others] = longFile("a", 3);
    const conflicting = { ...others[0], before: ["not what the first hit saw after it"] };
    const flat = {
      ...result,
      matches: [first, conflicting, others[1], ...longFile("c", 3), record],
    };
    expect(groupFileMatches(flat)).toBe(flat);
  });
});

it("returns the result itself when nothing gets shorter", () => {
  const cases: UnifiedGrepResultVO["matches"][] = [
    [],
    [hit],
    [hit, { ...hit, text: "conflict" }],
    [hit, record],
    [hit, { ...hit, drivePath: "/other" }],
    [record, { ...record, recordId: "r2" }],
  ];
  for (const matches of cases) {
    const flat = { ...result, matches };
    expect(groupFileMatches(flat)).toBe(flat);
  }
});

it("expands a result without groups to its matches", () => {
  expect(expandGrepGroups(result)).toBe(result.matches);
  expect(expandGrepGroups({ ...result, groups: [] })).toBe(result.matches);
});
