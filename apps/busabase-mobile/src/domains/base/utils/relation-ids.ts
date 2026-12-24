import type { BaseFieldVO } from "busabase-contract/types";
import { getRelationRecordIds } from "busabase-core/base/relation-record-ids";

/**
 * Every record id that the `relation` cells of these payloads point at, so a
 * screen can load all linked titles in one batched read instead of one request
 * per cell. Order-stable and de-duplicated.
 */
export function collectRelationRecordIds(
  payloads: ReadonlyArray<Record<string, unknown> | undefined>,
  fields: ReadonlyArray<BaseFieldVO>,
): string[] {
  const relationSlugs = fields.filter((field) => field.type === "relation").map((f) => f.slug);
  if (relationSlugs.length === 0) return [];
  const ids = new Set<string>();
  for (const payload of payloads) {
    if (!payload) continue;
    for (const slug of relationSlugs) {
      for (const id of getRelationRecordIds(payload[slug])) ids.add(id);
    }
  }
  return [...ids];
}
