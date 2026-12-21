import type { UnifiedGrepResultVO } from "busabase-contract/contract/grep-schemas";

type FileGroup = NonNullable<UnifiedGrepResultVO["groups"]>[number];

/** Encode only the final, budgeted matches. Keep the original if any line would be ambiguous. */
export function groupFileMatches(result: UnifiedGrepResultVO): UnifiedGrepResultVO {
  if (result.matches.length < 2) return result;
  const files = new Map<string, FileGroup>();
  for (const [index, match] of result.matches.entries()) {
    if (match.source !== "files") return result;
    const { line, column, text, before, after, ...metadata } = match;
    // A single asset can have different mount paths or owners.
    const key = JSON.stringify(metadata);
    let group = files.get(key);
    if (!group) {
      group = { ...metadata, hits: [], lines: {} };
      files.set(key, group);
    }
    group.hits.push([index, line, column, before.length, after.length]);
    for (const [offset, value] of [...before, text, ...after].entries()) {
      const n = line - before.length + offset;
      const previous = group.lines[n];
      if (n < 1 || (previous !== undefined && previous !== value)) return result;
      group.lines[n] = value;
    }
  }
  const grouped = { ...result, matches: [], groups: [...files.values()] };
  return JSON.stringify(grouped).length < JSON.stringify(result).length ? grouped : result;
}
