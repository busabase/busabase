import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { buildLargeIndexes, dropRetiredIndexes, type LargeIndex } from "openlib/db/large-indexes";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LARGE_INDEXES, RETIRED_INDEXES } from "../src/db/large-indexes";

const migrationsFolder = path.resolve(__dirname, "../../../apps/busabase/src/db/migrations");

// Different by one word, and the migration would build a second index, blocking everybody.
it.each(LARGE_INDEXES)("makes $name just like the migration does", ({ name, table, on }) => {
  const migrations = readdirSync(migrationsFolder)
    .filter((file) => file.endsWith(".sql"))
    .map((file) => readFileSync(path.join(migrationsFolder, file), "utf8"))
    .join("\n");
  expect(migrations).toContain(`CREATE INDEX IF NOT EXISTS "${name}" ON "${table}" ${on};`);
});

// One statement is enough to keep everybody waiting for hours.
it.each(RETIRED_INDEXES)("no migration builds %s, and one drops it", (name) => {
  const migrations = readdirSync(migrationsFolder)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => readFileSync(path.join(migrationsFolder, file), "utf8"))
    .join("\n");
  expect(migrations).not.toContain(`CREATE INDEX IF NOT EXISTS "${name}"`);
  expect(migrations).toContain(`DROP INDEX IF EXISTS "${name}";`);
});

/**
 * Needs a real PostgreSQL, whose user may create databases:
 * LARGE_INDEXES_PG_TEST_URL=postgres://… npx vitest run tests/large-indexes.test.ts
 */
const adminUrl = process.env.LARGE_INDEXES_PG_TEST_URL?.trim();

describe.skipIf(!adminUrl)("building large indexes on a real PostgreSQL", () => {
  const index: LargeIndex = {
    name: "notes_space_idx",
    table: "notes",
    on: 'USING btree ("space")',
  };
  const clients: postgres.Sql[] = [];
  let admin: postgres.Sql;
  let name: string;
  let sql: postgres.Sql;
  let log: string[];

  const connect = (max = 1) => {
    const url = new URL(adminUrl ?? "");
    url.pathname = `/${name}`;
    const client = postgres(url.toString(), { max, onnotice: () => {} });
    clients.push(client);
    return client;
  };
  const build = (client = sql, options: Partial<Parameters<typeof buildLargeIndexes>[1]> = {}) =>
    buildLargeIndexes(client, {
      indexes: [index],
      lookAgainMs: 20,
      log: (line) => log.push(line),
      ...options,
    });
  const byHand = (client: postgres.Sql) =>
    client.unsafe(`CREATE INDEX CONCURRENTLY "${index.name}" ON "notes" ${index.on}`).execute();
  const state = async (client = sql) => [
    ...(await client<{ id: number; valid: boolean }[]>`
      select i.indexrelid::int as id, i.indisvalid as valid from pg_index i
      join pg_class c on c.oid = i.indexrelid where c.relname = ${index.name}
    `),
  ];
  /** Somebody saved something and did not finish the transaction: every build waits for it. */
  const holdOpen = async (client = connect()) => {
    let letGo = () => {};
    let saved = () => {};
    const isSaved = new Promise<void>((done) => {
      saved = done;
    });
    const open = client.begin(async (tx) => {
      await tx`insert into notes values (-1, 'open')`;
      saved();
      await new Promise<void>((done) => {
        letGo = done;
      });
    });
    await isSaved;
    return async () => {
      letGo();
      await open;
    };
  };
  /** What an interrupted build leaves behind. */
  const interrupt = async () => {
    const finish = await holdOpen();
    const builder = connect();
    await builder`set statement_timeout = 200`;
    await expect(byHand(builder)).rejects.toMatchObject({ code: "57014" });
    await finish();
    expect(await state()).toEqual([{ valid: false, id: expect.any(Number) }]);
  };
  /** Several containers at once. For each of them the migrations come next: it has to stay. */
  const startTogether = async () => {
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        const client = connect();
        await build(client);
        for (let look = 0; look < 10; look += 1) {
          expect(await state(client)).toMatchObject([{ valid: true }]);
        }
      }),
    );
    // Undoing each other's work also ends well, after a multiple of the time.
    expect(log.filter((line) => line.includes("building it"))).toHaveLength(1);
  };

  beforeAll(() => {
    admin = postgres(adminUrl ?? "", { max: 1 });
  });
  afterAll(() => admin.end());
  beforeEach(async () => {
    log = [];
    name = `large_indexes_${randomUUID().replaceAll("-", "")}`;
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    sql = connect();
    await sql`create table notes (id int, space text)`;
    await sql`insert into notes select i, 's' || i % 50 from generate_series(1, 20000) i`;
  });
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.end({ timeout: 0 })));
    await admin.unsafe(`DROP DATABASE "${name}" WITH (FORCE)`);
  });

  it("builds it once and then leaves it alone", async () => {
    await build();
    const first = await state();
    expect(first).toEqual([{ valid: true, id: expect.any(Number) }]);
    await build();
    expect(await state()).toEqual(first);
    expect(log.at(-1)).toBe("notes_space_idx: there.");
  });

  it("leaves a database without the table to the migrations", async () => {
    await sql`drop table notes`;
    await build();
    expect(await state()).toEqual([]);
  });

  it("starts again after a build that was interrupted", async () => {
    await interrupt();
    await build();
    expect(await state()).toMatchObject([{ valid: true }]);
    expect(log.join("\n")).toContain("interrupted build");
  });

  it("ends well when several containers start at the same moment", startTogether);

  it("also when they all find an interrupted build", async () => {
    await interrupt();
    await startTogether();
  });

  it("lets everybody save while it waits", async () => {
    const finish = await holdOpen();
    const building = build();
    const writer = connect();
    await expect.poll(() => state(writer)).toMatchObject([{ valid: false }]);
    await writer`set statement_timeout = 1000`;
    await writer`insert into notes values (-2, 'meanwhile')`;
    await finish();
    await building;
    expect(await state()).toMatchObject([{ valid: true }]);
  });

  it("does not take away an index that somebody builds by hand", async () => {
    // The moment in which their build ends is the one to get wrong: go through it more than once.
    const [saver, person] = [connect(), connect()];
    for (let round = 0; round < 12; round += 1) {
      await sql`drop index if exists ${sql(index.name)}`;
      const finish = await holdOpen(saver);
      const theirs = byHand(person);
      await expect.poll(() => state()).toHaveLength(1);
      const [made] = await state();
      const ours = build(sql, { lookAgainMs: round });
      await expect.poll(() => log.join("\n")).toContain("somebody else");
      await finish();
      await Promise.all([theirs, ours]);
      expect(await state()).toEqual([{ valid: true, id: made?.id }]);
    }
  });

  const retire = () =>
    dropRetiredIndexes(sql, {
      names: [index.name],
      lookAgainMs: 20,
      log: (line) => log.push(line),
    });

  it("takes away an index that is not used any more, finished or not", async () => {
    await retire();
    expect(log).toEqual([]);
    await build();
    await retire();
    expect(await state()).toEqual([]);
    await interrupt();
    await retire();
    expect(await state()).toEqual([]);
  });

  it("also while the version before is still building it, and keeps nobody waiting", async () => {
    const finish = await holdOpen();
    const before = connect();
    const theirs = build(before).catch(() => "ended");
    const other = connect();
    await expect.poll(() => state(other)).toMatchObject([{ valid: false }]);
    const ours = retire();
    await expect.poll(() => log.join("\n")).toContain("starting again");
    await other`set statement_timeout = 1000`;
    await other`insert into notes values (-2, 'meanwhile')`;
    expect(await other`select 1 from notes where id = -2`).toHaveLength(1);
    // Its container is stopped, and the open transaction ends.
    await before.end({ timeout: 0 });
    await finish();
    await ours;
    expect(await theirs).toBe("ended");
    expect(await state(other)).toEqual([]);
  });

  it("gives up in the end, and says why", async () => {
    const finish = await holdOpen();
    await expect(build(sql, { giveUpAfterMs: 400 })).rejects.toThrow("pg_stat_activity");
    await finish();
    await build();
    expect(await state()).toMatchObject([{ valid: true }]);
  });

  it("is not stopped by the limits for ordinary statements, and puts them back", async () => {
    await admin.unsafe(`ALTER DATABASE "${name}" SET statement_timeout = '150ms'`);
    await admin.unsafe(`ALTER DATABASE "${name}" SET lock_timeout = '100ms'`);
    const limited = connect();
    const finish = await holdOpen();
    const building = build(limited);
    await new Promise((done) => setTimeout(done, 600));
    await finish();
    await building;
    expect(log.join("\n")).not.toContain("interrupted");
    const [limits] = await limited`
      select current_setting('statement_timeout') as statement, current_setting('lock_timeout') as lock
    `;
    expect(limits).toEqual({ statement: "150ms", lock: "100ms" });
  });

  it("passes on an error that looking again does not mend", async () => {
    await expect(
      build(sql, { indexes: [{ ...index, on: 'USING btree ("nowhere")' }] }),
    ).rejects.toMatchObject({ code: "42703" });
  });

  it("makes the very index the migrations make", async () => {
    await migrate(drizzle(sql), { migrationsFolder });
    const definitions = async () =>
      (
        await sql`select indexdef from pg_indexes where indexname in ${sql(LARGE_INDEXES.map((one) => one.name))} order by 1`
      ).map((row) => row.indexdef);
    const made = await definitions();
    expect(made).toHaveLength(LARGE_INDEXES.length);
    for (const one of LARGE_INDEXES) await sql.unsafe(`DROP INDEX "${one.name}"`);
    await build(sql, { indexes: LARGE_INDEXES });
    expect(await definitions()).toEqual(made);
  });
});
