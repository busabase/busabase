import type { Sql } from "postgres";

/**
 * Indexes that are added to tables which are already large where an app is hosted.
 *
 * A migration runs in a transaction, and in one PostgreSQL can only build an index while
 * nobody saves anything to the table: 34 seconds for 700,000 commits. So these are built
 * right before the migrations, by a new version that serves nobody yet, while the old one
 * goes on reading and saving. The migration says `IF NOT EXISTS` and finds them there.
 *
 * To add one: write `IF NOT EXISTS` into the generated migration and list the index in the
 * app's `LARGE_INDEXES`, which its deploy hands to `preparePostgres`.
 * An index on a column the same release adds cannot be listed; its column is not there yet.
 * Time it on values as long as the longest ones first. A build that is not done when
 * `giveUpAfterMs` is over starts from nothing at the next start, and no new version gets live.
 */
export interface LargeIndex {
  name: string;
  table: string;
  /** What follows the table in `CREATE INDEX`, exactly as in the migration. */
  on: string;
}

interface Options {
  indexes: LargeIndex[];
  log?: (line: string) => void;
  /** Fail after this long. The old version keeps serving, and the next start tries again. */
  giveUpAfterMs?: number;
  /** How long to leave it to somebody else before looking again. */
  lookAgainMs?: number;
}

/** Somebody else was at it too, or a time limit was reached: look again what is there. */
const LOOK_AGAIN = new Set([
  "23505", // both made it at the same moment
  "40P01", // deadlock
  "55P03", // lock_timeout
  "57014", // statement_timeout
]);

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const find = async (sql: Sql, name: string) => {
  const [found] = await sql<{ id: string; valid: boolean }[]>`
    select indexrelid::text as "id", indisvalid as "valid"
    from pg_index where indexrelid = to_regclass(${name})
  `;
  return found;
};

/**
 * Is somebody building the index, or doing something else that keeps a build out, such as
 * a vacuum? Whoever is holds the lock on the table. PostgreSQL gives that back a moment
 * before the index counts as finished; until then a transaction is still changing its row.
 */
const isBusy = async (sql: Sql, { name, table }: LargeIndex) => {
  const holders = await sql`
    select 1 from pg_locks
    where pid <> pg_backend_pid() and granted and (
      (
        locktype = 'relation'
        and database = (select oid from pg_database where datname = current_database())
        and relation = to_regclass(${table})
        and mode = 'ShareUpdateExclusiveLock'
      ) or (
        locktype = 'transactionid'
        and transactionid = (select xmax from pg_index where indexrelid = to_regclass(${name}))
      )
    )
  `;
  return holders.length > 0;
};

const buildOne = async (
  sql: Sql,
  target: LargeIndex,
  { giveUpAfterMs, lookAgainMs, log }: Required<Omit<Options, "indexes">>,
) => {
  const { name, table, on } = target;
  const began = Date.now();
  const seconds = () => `${Math.round((Date.now() - began) / 1000)} s`;
  let said = "";
  const say = (line: string) => {
    if (line !== said) log(`${name}: ${line}`);
    said = line;
  };
  let ourTurn = false;
  try {
    for (;;) {
      const [{ exists } = { exists: false }] = await sql<{ exists: boolean }[]>`
        select to_regclass(${table}) is not null as "exists"
      `;
      if (!exists) return say("a new database, the migrations make it.");
      const index = await find(sql, name);
      if (index?.valid) return say(said ? `there, after ${seconds()}.` : "there.");
      const left = giveUpAfterMs - (Date.now() - began);
      if (left <= 0) {
        throw new Error(
          `${name} was not finished in ${seconds()}. A transaction that stays open keeps it waiting (see pg_stat_activity). Nothing is lost: the next start tries again.`,
        );
      }
      if (!ourTurn) {
        // Never by waiting in the database: a build waits for every statement that is
        // older, and this one would be.
        const [lock] = await sql<{ ours: boolean }[]>`
          select pg_try_advisory_lock(hashtextextended(${`build index ${name}`}, 0)) as "ours"
        `;
        ourTurn = lock?.ours === true;
        // What was there before it was our turn says nothing any more.
        if (ourTurn) continue;
      }
      if (!ourTurn || (await isBusy(sql, target))) {
        say(`${table} is being worked on by somebody else, waiting.`);
        await wait(Math.min(lookAgainMs, left));
        continue;
      }
      // Nobody is at it, so it was interrupted, unless they finished since we looked.
      if (index) {
        const now = await find(sql, name);
        if (now?.id !== index.id || now.valid) continue;
      }
      try {
        // The limits meant for ordinary statements would end every build of a large table.
        await sql.unsafe("SET lock_timeout = 0");
        await sql.unsafe(`SET statement_timeout = ${left}`);
        if (index) {
          say("left over from an interrupted build, starting again.");
          await sql.unsafe(`DROP INDEX CONCURRENTLY IF EXISTS "${name}"`);
        } else {
          say("building it, everybody can go on saving.");
          await sql.unsafe(`CREATE INDEX CONCURRENTLY IF NOT EXISTS "${name}" ON "${table}" ${on}`);
        }
      } catch (error) {
        if (!LOOK_AGAIN.has((error as { code?: string }).code ?? "")) throw error;
        await wait(Math.min(lookAgainMs, left));
      } finally {
        await sql.unsafe("RESET statement_timeout; RESET lock_timeout").catch(() => {});
      }
    }
  } finally {
    if (ourTurn) {
      await sql`
        select pg_advisory_unlock(hashtextextended(${`build index ${name}`}, 0))
      `.catch(() => {});
    }
  }
};

/** `sql` has to be a client with one connection that nothing else uses. */
export const buildLargeIndexes = async (
  sql: Sql,
  {
    indexes,
    log = (line) => console.log(line),
    giveUpAfterMs = 30 * 60_000,
    lookAgainMs = 2_000,
  }: Options,
): Promise<void> => {
  for (const index of indexes) await buildOne(sql, index, { giveUpAfterMs, lookAgainMs, log });
};

/**
 * Takes an index away that an earlier version listed, before the migrations would: theirs
 * waits for whoever works on the table, and everybody who reads it then waits behind them.
 *
 * That earlier version may still be building it, or PostgreSQL may be for a container that
 * is gone: it does not notice. Whoever builds holds the name's lock, so its builds are
 * ended until the lock is ours, and nobody starts another one.
 */
export const dropRetiredIndexes = async (
  sql: Sql,
  {
    names,
    log = (line) => console.log(line),
    giveUpAfterMs = 30 * 60_000,
    lookAgainMs = 1_000,
  }: Omit<Options, "indexes"> & { names: string[] },
): Promise<void> => {
  for (const name of names) {
    const until = Date.now() + giveUpAfterMs;
    let ourTurn = false;
    try {
      while (!ourTurn) {
        const [lock] = await sql<{ ours: boolean }[]>`
          select pg_try_advisory_lock(hashtextextended(${`build index ${name}`}, 0)) as "ours"
        `;
        ourTurn = lock?.ours === true;
        if (ourTurn) break;
        if (Date.now() > until) {
          throw new Error(`${name} is not used any more, but somebody goes on building it.`);
        }
        await sql`
          select pg_cancel_backend(pid) from pg_stat_activity
          where datname = current_database() and usename = current_user
            and pid <> pg_backend_pid() and backend_type = 'client backend' and state = 'active'
            and query like ${`CREATE INDEX CONCURRENTLY%"${name}"%`}
        `;
        await wait(lookAgainMs);
      }
      if (!(await find(sql, name))) continue;
      log(`${name}: not used any more, taking it away.`);
      await sql.unsafe("SET lock_timeout = 0");
      await sql.unsafe(`SET statement_timeout = ${Math.max(1, until - Date.now())}`);
      await sql.unsafe(`DROP INDEX CONCURRENTLY IF EXISTS "${name}"`);
    } finally {
      await sql.unsafe("RESET statement_timeout; RESET lock_timeout").catch(() => {});
      if (ourTurn) {
        await sql`
          select pg_advisory_unlock(hashtextextended(${`build index ${name}`}, 0))
        `.catch(() => {});
      }
    }
  }
};
