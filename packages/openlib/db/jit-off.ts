import type { Sql } from "postgres";

/**
 * Switch PostgreSQL's JIT compiler off for the role this connects as, in this database.
 *
 * PostgreSQL compiles a query once its estimated price passes `jit_above_cost`. Many of
 * ours look expensive while they touch a few hundred rows (Busabase's access rules most of
 * all), so compiling is most of what they take: 4 of 5 seconds for one page of Busabase's
 * activity feed. Asked by every agent, one such query can keep a whole site from answering.
 *
 * On the role, because a pooler refuses connections that bring a setting along (see
 * `./replicas`). Every connection opened from then on has it, in the read
 * replicas as well; a role may do this for itself. Where it may not, that is only slower:
 * said once in the log, and the start goes on.
 */
export const turnJitOff = async (
  sql: Sql,
  log: (line: string) => void = (line) => console.log(line),
): Promise<void> => {
  try {
    const [found] = await sql<{ jit: string | null }[]>`
      select current_setting('jit', true) as "jit"
    `;
    if (found?.jit !== "on") return log("jit: off.");
    await sql.unsafe(`do $$ begin
      execute format('alter role current_user in database %I set jit = off', current_database());
    end $$`);
    log("jit: switched off for new connections.");
  } catch (error) {
    log(`jit: could not be switched off, going on: ${(error as Error).message}`);
  }
};
