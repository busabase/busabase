/**
 * Research benchmark: current store/manager versus a metadata-only prototype.
 * This does not install or enable the proposed production observer.
 *
 * NODE_OPTIONS=--conditions=react-server pnpm --filter busabase-core exec tsx \
 *   scripts/bench-agent-session-observation.ts
 * SESSION_OBSERVATION_BENCH_ENGINE=postgres additionally requires a loopback-only
 * SESSION_OBSERVATION_BENCH_ADMIN_URL pointing to /postgres. Only a newly created
 * formula_acceptance_observation_* database is migrated, seeded, and dropped.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { type BusabaseDatabase, runWithBusabaseContext } from "../src/context";
import type { DbInstance } from "../src/db";
import * as schema from "../src/db/schema";
import { busabaseAgentSessions as sessions } from "../src/domains/agents/schema/agent-sessions";

const engine = process.env.SESSION_OBSERVATION_BENCH_ENGINE ?? "pglite";
assert(["pglite", "postgres"].includes(engine));
const samples = Number(process.env.SESSION_OBSERVATION_BENCH_SAMPLES ?? 25);
const windowMs = Number(process.env.SESSION_OBSERVATION_BENCH_WINDOW_MS ?? 6_000);
assert(Number.isInteger(samples) && samples >= 10 && samples <= 200);
assert(Number.isFinite(windowMs) && windowMs >= 2_000 && windowMs <= 60_000);
const sessionId = "observation_benchmark_session";
const spaceId = "observation_benchmark_space";
const databasePattern = /^formula_acceptance_observation_\d+_[a-f0-9]{8}$/;
const storageDir = await mkdtemp(path.join(tmpdir(), "observation-benchmark-storage-"));
const previousStorage = process.env.STORAGE_URL;
process.env.STORAGE_URL = `local:${storageDir}`;
// Never start the real supervisor or send an agent command in this fixture.
process.env.BUSABASE_AGENT_SUPERVISOR_ENABLED = "false";

let database: DbInstance;
let pglite: PGlite | undefined;
let pgClient: postgres.Sql | undefined;
let admin: postgres.Sql | undefined;
let databaseName: string | undefined;
let databaseCreated = false;
const failures: unknown[] = [];
let statements = 0;
const logger = { logQuery: () => statements++ };
const migrationsFolder = path.resolve(
  import.meta.dirname,
  "../../../apps/busabase/src/db/migrations",
);
const originalInfo = console.info;
let diagnosticRecords = 0;
const report: Record<string, unknown> = {
  kind: "research_prototype_comparison_not_production_acceptance",
  engine,
  node: process.version,
  createdAt: new Date().toISOString(),
  samples,
  windowMs,
  exclusions: ["supervisor", "browser", "host authorization", "provider", "console formatting/io"],
};
const micro: Record<string, unknown>[] = [];
const idle: Record<string, unknown>[] = [];
const cpuMs = (usage: NodeJS.CpuUsage) => (usage.user + usage.system) / 1_000;
const round = (n: number) => Math.round(n * 1_000) / 1_000;
function summary(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    medianMs: round(sorted[Math.floor(sorted.length / 2)] ?? 0),
    p95Ms: round(sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0),
    maxMs: round(sorted.at(-1) ?? 0),
  };
}
const runAs = <T>(operation: () => Promise<T>) =>
  runWithBusabaseContext(
    { db: database as BusabaseDatabase, spaceId, isSpaceManager: true },
    operation,
  );

try {
  if (engine === "postgres") {
    const url = new URL(process.env.SESSION_OBSERVATION_BENCH_ADMIN_URL ?? "");
    assert(["postgres:", "postgresql:"].includes(url.protocol));
    assert(["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname));
    assert(url.pathname === "/postgres" && !url.search && !url.hash);
    admin = postgres(url.href, { max: 1, prepare: false, onnotice: () => {} });
    databaseName = `formula_acceptance_observation_${process.pid}_${randomBytes(4).toString("hex")}`;
    assert(databasePattern.test(databaseName));
    await admin.unsafe(`create database "${databaseName}"`);
    databaseCreated = true;
    url.pathname = `/${databaseName}`;
    pgClient = postgres(url.href, { max: 10, prepare: false, onnotice: () => {} });
    database = drizzlePostgres({ client: pgClient, schema, logger });
    await migratePostgres(database, { migrationsFolder });
    report.databaseVersion = (await pgClient`select version()`)[0]?.version;
  } else {
    pglite = await PGlite.create({ extensions: { pg_trgm } });
    database = drizzlePglite({ client: pglite, schema, logger });
    await migratePglite(database, { migrationsFolder });
    report.databaseVersion = (
      await pglite.query<{ version: string }>("select version()")
    ).rows[0]?.version;
  }
  const { loadSessionRuntime, loadSessionEvents, persistSessionCreated } = await import(
    "../src/domains/agents/logic/agent-session-store"
  );
  const { subscribeAgentSession } = await import(
    "../src/domains/agents/logic/agent-session-manager"
  );
  const now = new Date().toISOString();
  await runAs(() =>
    persistSessionCreated({
      id: sessionId,
      slug: "synthetic:benchmark",
      agentName: "Synthetic benchmark",
      transport: "remote-websocket",
      status: "idle",
      createdAt: now,
      lastActivityAt: now,
      error: null,
      title: null,
      modelOption: null,
    }),
  );
  console.info = () => {
    diagnosticRecords++;
  };

  // Exactly the proposed read shape, isolated from the production implementation.
  const probe = async () => {
    const [row] = await database
      .select({
        status: sessions.status,
        head: sql<number>`case when ${sessions.journalMode} = 'supervised'
        then ${sessions.journalHead} else coalesce((select e.seq
        from busabase_agent_session_events e where e.session_id = busabase_agent_sessions.id
        order by e.seq desc limit 1), 0) end`,
      })
      .from(sessions)
      .where(
        and(eq(sessions.id, sessionId), eq(sessions.spaceId, spaceId), isNull(sessions.actorId)),
      );
    assert(row?.status === "idle");
    return Number(row.head);
  };
  const fullPoll = async (head: number) =>
    runAs(async () => {
      const runtime = await loadSessionRuntime(sessionId);
      assert(runtime && runtime.lastEventSeq === head);
      assert((await loadSessionEvents(sessionId, head)).length === 0);
    });
  let seeded = 0;
  for (const history of [0, 10_000, 100_000]) {
    if (history > seeded) {
      await database.execute(sql`insert into busabase_agent_session_events (id, session_id, seq, kind, payload)
        select 'observation_event_' || n, ${sessionId}, n, 'acpUpdate',
        jsonb_build_object('acpUpdate', jsonb_build_object('sessionUpdate', 'agent_message_chunk',
          'text', repeat('x', 200), '_meta', jsonb_build_object('buda.im', jsonb_build_object('seq', n))))
        from generate_series(${seeded + 1}::integer, ${history}::integer) n`);
      seeded = history;
      await database.execute(sql`analyze busabase_agent_session_events`);
    }
    for (const mode of ["legacy", "supervised"] as const) {
      await database
        .update(sessions)
        .set({ journalMode: mode, journalHead: history })
        .where(eq(sessions.id, sessionId));
      for (const variant of ["current-full-poll", "metadata-query-prototype"] as const) {
        const operation =
          variant === "current-full-poll"
            ? () => fullPoll(history)
            : async () => {
                assert.equal(await probe(), history);
              };
        for (let i = 0; i < 3; i++) await operation();
        const durations: number[] = [];
        const startQueries = statements;
        const cpu = process.cpuUsage();
        for (let i = 0; i < samples; i++) {
          const started = performance.now();
          await operation();
          durations.push(performance.now() - started);
        }
        const result = {
          variant,
          mode,
          history,
          samples,
          queriesPerOperation: (statements - startQueries) / samples,
          ...summary(durations),
          clientCpuMs: round(cpuMs(process.cpuUsage(cpu))),
          rssBytes: process.memoryUsage().rss,
        };
        assert.equal(
          result.queriesPerOperation,
          variant === "current-full-poll" ? (mode === "legacy" ? 4 : 7) : 1,
        );
        micro.push(result);
        console.log(JSON.stringify({ stage: "micro", engine, ...result }));
      }
    }
  }

  // Current manager subscriptions are real async generators. The comparison
  // schedule is explicitly a research prototype, not the proposed full observer.
  for (const mode of ["legacy", "supervised"] as const) {
    await database.update(sessions).set({ journalMode: mode }).where(eq(sessions.id, sessionId));
    for (const subscribers of [1, 10]) {
      for (const variant of ["current-manager", "shared-probe-prototype"] as const) {
        const signal = new AbortController();
        const cancel = setTimeout(() => signal.abort(), windowMs);
        const delay = monitorEventLoopDelay({ resolution: 10 });
        delay.enable();
        const startQueries = statements;
        const cpu = process.cpuUsage();
        const started = performance.now();
        try {
          if (variant === "current-manager") {
            await Promise.all(
              Array.from({ length: subscribers }, () =>
                runAs(async () => {
                  for await (const event of subscribeAgentSession(
                    sessionId,
                    seeded,
                    signal.signal,
                  )) {
                    assert.fail(`Idle benchmark unexpectedly received event ${event.seq}`);
                  }
                }),
              ),
            );
          } else {
            // All references share one IO chain. No consumer event work is
            // being measured by this idle-only prototype.
            const observers = new Set(Array.from({ length: subscribers }, () => () => {}));
            while (!signal.signal.aborted) {
              assert.equal(await probe(), seeded);
              if (signal.signal.aborted) break;
              await new Promise<void>((resolve) => {
                const done = () => {
                  clearTimeout(timer);
                  signal.signal.removeEventListener("abort", done);
                  resolve();
                };
                const timer = setTimeout(done, 2_000);
                signal.signal.addEventListener("abort", done, { once: true });
                if (signal.signal.aborted) done();
              });
            }
            observers.clear();
          }
        } finally {
          clearTimeout(cancel);
          delay.disable();
        }
        const elapsedMs = performance.now() - started;
        const result = {
          variant,
          mode,
          subscribers,
          history: seeded,
          elapsedMs: round(elapsedMs),
          queries: statements - startQueries,
          queriesPerSecond: round(((statements - startQueries) * 1_000) / elapsedMs),
          clientCpuMs: round(cpuMs(process.cpuUsage(cpu))),
          eventLoopP95Ms: round(delay.percentile(95) / 1e6),
          rssBytes: process.memoryUsage().rss,
        };
        idle.push(result);
        console.log(JSON.stringify({ stage: "idle", engine, ...result }));
      }
    }
  }
  report.micro = micro;
  report.idle = idle;
  report.diagnosticRecordsWithNullSink = diagnosticRecords;
  report.clientCpuNote =
    engine === "postgres"
      ? "Excludes PostgreSQL server CPU"
      : "Includes in-process PGlite WASM CPU";
  report.processMaxRssKiB = process.resourceUsage().maxRSS;
} catch (error) {
  failures.push(error);
} finally {
  console.info = originalInfo;
  const closed = await Promise.allSettled([pgClient?.end({ timeout: 5 }), pglite?.close()]);
  for (const result of closed) if (result.status === "rejected") failures.push(result.reason);
  if (admin) {
    try {
      if (databaseCreated && databaseName && databasePattern.test(databaseName))
        await admin.unsafe(`drop database "${databaseName}" with (force)`);
    } catch (error) {
      failures.push(error);
    } finally {
      await admin.end({ timeout: 5 }).catch((error: unknown) => failures.push(error));
    }
  }
  await rm(storageDir, { recursive: true, force: true }).catch((error: unknown) =>
    failures.push(error),
  );
  if (previousStorage === undefined) delete process.env.STORAGE_URL;
  else process.env.STORAGE_URL = previousStorage;
}
if (failures.length) throw new AggregateError(failures, "Benchmark or fixture cleanup failed");
const output = process.env.SESSION_OBSERVATION_BENCH_OUTPUT;
if (output) {
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
}
console.log(
  JSON.stringify({ stage: "complete", engine, microCases: micro.length, idleCases: idle.length }),
);
