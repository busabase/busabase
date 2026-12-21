import { expect, it } from "vitest";
import { LONG_LINE_GUARD_CHARS, scanLines } from "../src/logic/text-scan-core";

const lines = async function* (values: string[]) {
  yield* values;
};
const scan = (values: string[], pattern: RegExp, contextLines: number) =>
  scanLines(lines(values), {
    regex: pattern,
    contextLines,
    maxMatches: 100,
    deadline: Date.now() + 60_000,
  });

it("cuts a long line the same way as a hit and as context", async () => {
  const long = `needle ${"x".repeat(LONG_LINE_GUARD_CHARS * 4)}`;
  const shown = `${long.slice(0, LONG_LINE_GUARD_CHARS)}…`;
  const { hits } = await scan(["needle above", long, "needle below"], /needle/, 1);

  expect(hits.map((hit) => hit.line)).toEqual([1, 2, 3]);
  expect(hits[0].after).toEqual([shown]);
  expect(hits[1].text).toBe(shown);
  expect(hits[2].before).toEqual([shown]);
});

it("leaves lines at the guard length untouched", async () => {
  const exact = "y".repeat(LONG_LINE_GUARD_CHARS);
  const { hits } = await scan([exact, "needle", exact], /needle/, 1);

  expect(hits[0].before).toEqual([exact]);
  expect(hits[0].after).toEqual([exact]);
});
