import "server-only";

import { desc, type SQL, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { getDb } from "../db";
import type { AclPlan } from "./acl-list-sql";

type Db = Awaited<ReturnType<typeof getDb>>;

/** How many of the newest rows are looked at one by one before the whole space is read instead. */
const NEAR_ROWS = 2_000;

export interface NewestFirstStep {
  plan: AclPlan;
  /** Belongs in the WHERE: which rows this step looks at. */
  within: SQL | undefined;
  /** Belongs first in the ORDER BY, before the id. */
  newest: SQL;
}

/**
 * The newest rows the caller may see, one page of them, from a table that is
 * mostly read by people who see nearly all of it and sometimes by somebody who
 * sees nearly nothing.
 *
 * - The first are served by walking the (space, time, id) index and checking row
 *   by row: a page is full after a few dozen rows.
 * - For the second that walk never fills a page. It crosses the whole space, one
 *   index lookup after another: seconds. For them PostgreSQL has to read the space
 *   once and hash it.
 *
 * Nobody knows beforehand who is asking, so the walk is given the newest
 * {@link NEAR_ROWS} rows. Only when those do not fill the page, and there are
 * older ones, the whole space is read. Both steps return the same rows in the same
 * order; they differ in what they cost.
 *
 * `where` are the conditions of `read` other than access: what the caller would
 * walk if it could see everything. `read` runs once or twice.
 *
 * `isSparse` says that `where` may hold for few of the rows, such as those of one
 * person. The walk would then check access on every row it passes, also on the ones
 * of everybody else: 2.5 to 8 s for somebody who did 30 of 660,000 things. So the
 * newest {@link NEAR_ROWS} that fit are picked first, and only those are checked.
 */
export const readNewestFirst = async <Row>(
  db: Db,
  source: {
    table: PgTable;
    at: PgColumn;
    id: PgColumn;
    where: SQL | undefined;
    isSparse?: boolean;
  },
  size: number,
  read: (step: NewestFirstStep) => Promise<Row[]>,
): Promise<Row[]> => {
  const edge = (column: PgColumn) =>
    db
      .select({ value: column })
      .from(source.table)
      .where(source.where)
      .orderBy(desc(source.at), desc(source.id))
      .limit(1)
      .offset(NEAR_ROWS);
  const picked = () =>
    db
      .select({ value: source.id })
      .from(source.table)
      .where(source.where)
      .orderBy(desc(source.at), desc(source.id))
      .limit(NEAR_ROWS + 1);
  const near = await read({
    plan: "few",
    // By id as well: an import writes any number of rows at one and the same moment.
    within: source.isSparse
      ? // An array, not a join: PostgreSQL then looks those rows up and nothing else.
        sql`${source.id} = any(array(${picked()}))`
      : sql`(${source.at}, ${source.id}) >= (coalesce((${edge(source.at)}), '-infinity'::timestamptz), coalesce((${edge(source.id)}), ''))`,
    newest: desc(source.at),
  });
  if (near.length >= size || (await edge(source.id)).length === 0) return near;
  return read({
    plan: "hash",
    within: undefined,
    // The same order, written so that no index provides it: PostgreSQL expects to
    // fill the page early and would walk the index once more.
    newest: sql`${source.at} + interval '0' desc`,
  });
};
