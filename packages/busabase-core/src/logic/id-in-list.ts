import { type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

/** Up to here the ids may drive an index scan; past it they only filter rows. */
const INDEXABLE_IDS = 100;

/**
 * `column` is one of `ids`, for a list with no useful upper limit, such as
 * every node in a folder. The whole list is ONE bound parameter: `inArray`
 * binds one per id, again for each place the condition appears, and postgres.js
 * refuses a statement with 65,534 or more. A folder with 14,000 children
 * reached 70,000 in the file search.
 *
 * `|| ''` keeps a long list out of index conditions. There the planner can put
 * it inside a nested loop, which reprocesses the whole list for every outer
 * row: quadratic in the folder, 1.4 s for 1,000 nodes and one file on PGlite.
 * As a filter, PostgreSQL hashes the list once and looks each row up in it.
 * Joining to `unnest($1)` instead is no better: without table statistics it
 * becomes a nested loop over the list.
 */
export const idInList = (column: PgColumn, ids: readonly string[]): SQL => {
  const list = sql`any(${sql.param([...ids])}::text[])`;
  return ids.length <= INDEXABLE_IDS ? sql`${column} = ${list}` : sql`(${column} || '') = ${list}`;
};
