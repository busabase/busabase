import type { UnifiedGrepResultVO } from "busabase-contract/contract/grep-schemas";

type FileGroup = NonNullable<UnifiedGrepResultVO["groups"]>[number];

/**
 * Encode only the final, budgeted matches. File hits are grouped all together or not at all:
 * a files-only result never comes back half in `groups` and half in `matches`. Hits from other
 * sources always stay in `matches`, in their original relative order: a hit's index is its
 * position in the full list, and the remaining positions are the `matches` entries in order.
 */
export function groupFileMatches(result: UnifiedGrepResultVO): UnifiedGrepResultVO {
  if (result.matches.length < 2) return result;
  const groups = new Map<string, FileGroup>();
  for (const [index, match] of result.matches.entries()) {
    if (match.source !== "files") continue;
    const { line, column, text, before, after, ...metadata } = match;
    // A single asset can have different mount paths or owners.
    const key = JSON.stringify(metadata);
    let group = groups.get(key);
    if (!group) {
      group = { ...metadata, hits: [], lines: {} };
      groups.set(key, group);
    }
    group.hits.push([index, line, column, before.length, after.length]);
    for (const [offset, value] of [...before, text, ...after].entries()) {
      const n = line - before.length + offset;
      const previous = group.lines[n];
      if (n < 1 || (previous !== undefined && previous !== value)) return result;
      group.lines[n] = value;
    }
  }
  if (groups.size === 0) return result;

  const encoded = {
    ...result,
    matches: result.matches.filter((match) => match.source !== "files"),
    groups: [...groups.values()],
  };
  return JSON.stringify(encoded).length < JSON.stringify(result).length ? encoded : result;
}
