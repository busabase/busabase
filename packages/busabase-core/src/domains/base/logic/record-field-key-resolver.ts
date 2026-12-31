import "server-only";

import { ORPCError } from "@orpc/server";
import { and, eq, isNotNull } from "drizzle-orm";
import { getDb } from "../../../db";
import { busabaseBaseFields } from "../../../db/schema";
import { coerceNumberFieldValues } from "../utils/number-field-values";
import {
  describeRecordFieldKeyProblem,
  type RecordFieldKeyDef,
  resolveRecordFieldKeys,
} from "../utils/record-field-keys";

/** The parts of a Base a record write's keys are matched against. */
export interface RecordFieldKeyBase {
  id: string;
  slug: string;
  fields: ReadonlyArray<RecordFieldKeyDef & { type: string }>;
}

/**
 * Record writes' `fields` keys → field slugs (see `utils/record-field-keys.ts`
 * for the rules and why mixed unknown keys stay tolerated). One resolver per
 * request: the deleted-field slugs are read once, and only when some key is
 * not already a live slug — the common, all-slug write costs no query.
 * Number fields come out holding numbers (`utils/number-field-values.ts`).
 */
export const createRecordFieldKeyResolver = (base: RecordFieldKeyBase) => {
  const liveSlugs = new Set(base.fields.map((field) => field.slug));
  let deletedSlugs: Promise<Set<string>> | null = null;
  const loadDeletedSlugs = async () => {
    const db = await getDb();
    const rows = await db
      .select({ slug: busabaseBaseFields.slug })
      .from(busabaseBaseFields)
      .where(and(eq(busabaseBaseFields.baseId, base.id), isNotNull(busabaseBaseFields.deletedAt)));
    return new Set(rows.map((row) => row.slug));
  };
  return async (fields: Record<string, unknown>, label?: string) => {
    if (Object.keys(fields).every((key) => liveSlugs.has(key))) {
      return coerceNumberFieldValues(fields, base.fields);
    }
    deletedSlugs ??= loadDeletedSlugs();
    const result = resolveRecordFieldKeys(fields, base.fields, await deletedSlugs);
    if (result.ok) return coerceNumberFieldValues(result.fields, base.fields);
    throw new ORPCError("BAD_REQUEST", {
      message: `${label ? `${label}: ` : ""}${describeRecordFieldKeyProblem(result.problem, base)}`,
      data: { problem: result.problem, fieldSlugs: [...liveSlugs] },
    });
  };
};
