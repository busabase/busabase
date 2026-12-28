import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { getDb } from "../../../db";
import { busabaseBaseFields, busabaseCommits, busabaseRecords } from "../../../db/schema";
import { fieldPreviewText } from "../../dashboard/helpers/field";
import { getPrimaryField } from "../utils/primary-field";

type Db = Awaited<ReturnType<typeof getDb>>;

const TITLE_LENGTH = 80;

/**
 * What each record is called: its primary field, as its page shows it. A record
 * without one is missing from the result. The caller has checked access.
 */
export const loadRecordTitles = async (
  db: Db,
  recordIds: readonly string[],
): Promise<Map<string, string>> => {
  const ids = [...new Set(recordIds)];
  if (ids.length === 0) return new Map();
  const fields = await db
    .select({
      baseId: busabaseBaseFields.baseId,
      slug: busabaseBaseFields.slug,
      type: busabaseBaseFields.type,
      position: busabaseBaseFields.position,
    })
    .from(busabaseBaseFields)
    .where(
      and(
        isNull(busabaseBaseFields.deletedAt),
        inArray(
          busabaseBaseFields.baseId,
          db
            .select({ baseId: busabaseRecords.baseId })
            .from(busabaseRecords)
            .where(inArray(busabaseRecords.id, ids)),
        ),
      ),
    );
  const titles = await Promise.all(
    [...new Set(fields.map(({ baseId }) => baseId))].map(async (baseId) => {
      const primary = getPrimaryField({
        fields: fields.filter((field) => field.baseId === baseId),
      });
      if (!primary) return [];
      // Only that one value: the rest of a record can be a whole article.
      const rows = await db
        .select({
          id: busabaseRecords.id,
          value: sql<unknown>`${busabaseCommits.payload} -> ${primary.slug}`,
        })
        .from(busabaseRecords)
        .innerJoin(busabaseCommits, eq(busabaseCommits.id, busabaseRecords.headCommitId))
        .where(and(eq(busabaseRecords.baseId, baseId), inArray(busabaseRecords.id, ids)));
      return rows.map(({ id, value }): [string, string] => [
        id,
        fieldPreviewText(value, primary.type).replace(/\s+/g, " ").trim().slice(0, TITLE_LENGTH),
      ]);
    }),
  );
  return new Map(titles.flat().filter(([, title]) => title));
};

/** "Customers / Ms Wang", or the Base alone for a record without a title. */
export const placeOfRecord = (base: string, title: string | undefined): string =>
  title ? `${base} / ${title}` : base;
