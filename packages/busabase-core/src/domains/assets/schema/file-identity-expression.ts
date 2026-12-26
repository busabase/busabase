import { type SQL, type SQLWrapper, sql } from "drizzle-orm";

/** Keep the expression identical in the trigram indexes and live file queries. */
export function fileIdentityText(...fields: SQLWrapper[]): SQL<string> {
  const parts = fields.map((field) => sql`coalesce(${field}, '')`);
  return sql<string>`${sql.join(parts, sql` || E'\\n' || `)}`;
}

// Only the bounded preview uses this index. An ordered index scan is
// expensive for the exact short-term fallback when no usage matches.
export const fileRecencyWorkspace = (spaceId: SQLWrapper): SQL<string> =>
  sql<string>`coalesce(${spaceId}, '')`;
