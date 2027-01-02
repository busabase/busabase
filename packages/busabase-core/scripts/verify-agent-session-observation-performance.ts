/**
 * Actual agent-session observation acceptance, not a schedule/query prototype.
 *
 * NODE_OPTIONS=--conditions=react-server pnpm --filter busabase-core exec tsx \
 *   scripts/verify-agent-session-observation-performance.ts
 *
 * SESSION_OBSERVATION_VERIFY_ENGINE=pglite|postgres (default pglite)
 * SESSION_OBSERVATION_VERIFY_SAMPLE_MS=2000..60000 (default 60000)
 * SESSION_OBSERVATION_VERIFY_WARMUP_MS=8000..15000 (default 8000)
 * SESSION_OBSERVATION_VERIFY_ADMIN_URL or ..._ADMIN_FILE: loopback /postgres only.
 * SESSION_OBSERVATION_VERIFY_OUTPUT: structured report, written after cleanup.
 * Only fresh formula_acceptance_observation_verify_* databases are touched.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import type { AgentSessionVO } from "busabase-contract/domains/agents/types";
import { eq, sql } from "drizzle-orm";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { type BusabaseDatabase, runWithBusabaseContext } from "../src/context";
import type { DbInstance } from "../src/db";
import * as schema from "../src/db/schema";
import {
  type AgentSessionWriterLease,
  appendJournalEvents,
  claimWriterLease,
  createJournalSession,
  releaseWriterLease,
} from "../src/domains/agents/logic/agent-session-journal-store";
import { subscribeAgentSession } from "../src/domains/agents/logic/agent-session-manager";
import { getAgentSessionObserverMetrics } from "../src/domains/agents/logic/agent-session-observer";
import {
  type AgentSessionLease,
  acquireSessionLease,
  persistSessionCreated,
  persistSessionEvents,
  releaseSessionLease,
} from "../src/domains/agents/logic/agent-session-store";
import { busabaseAgentSessions as sessions } from "../src/domains/agents/schema/agent-sessions";

const engine = process.env.SESSION_OBSERVATION_VERIFY_ENGINE ?? "pglite";
assert(["pglite", "postgres"].includes(engine));
assert(Number(process.versions.node.split(".")[0]) >= 24, "Use the supported Node 24+ runtime");
const sampleMs = Number(process.env.SESSION_OBSERVATION_VERIFY_SAMPLE_MS ?? 60_000);
const warmupMs = Number(process.env.SESSION_OBSERVATION_VERIFY_WARMUP_MS ?? 8_000);
assert(Number.isInteger(sampleMs) && sampleMs >= 2_000 && sampleMs <= 60_000);
assert(Number.isInteger(warmupMs) && warmupMs >= 8_000 && warmupMs <= 15_000);
const scope = { spaceId: "observation-acceptance-space", actorId: "observation-acceptance-actor" };
const databasePattern = /^formula_acceptance_observation_verify_\d+_[a-f0-9]{8}$/;
const storageDir = await mkdtemp(path.join(tmpdir(), "observation-verify-storage-"));
const previousEnvironment = {
  STORAGE_URL: process.env.STORAGE_URL,
  REDIS_URL: process.env.REDIS_URL,
  BUSABASE_AGENT_SUPERVISOR_ENABLED: process.env.BUSABASE_AGENT_SUPERVISOR_ENABLED,
  BUSABASE_AGENT_LEGACY_WRITERS_DRAINED: process.env.BUSABASE_AGENT_LEGACY_WRITERS_DRAINED,
};
process.env.STORAGE_URL = `local:${storageDir}`;
delete process.env.REDIS_URL;
process.env.BUSABASE_AGENT_SUPERVISOR_ENABLED = "false";
process.env.BUSABASE_AGENT_LEGACY_WRITERS_DRAINED = "true";

type Mode = "legacy" | "supervised";
type QueryKind =
  | "observer_metadata"
  | "event_page_metadata"
  | "event_page_payload"
  | "historical_aggregate"
  | "command_hydration"
  | "write_or_transaction"
  | "other";
const counts = new Map<QueryKind, number>();
let totalStatements = 0;
const logger = {
  logQuery(query: string) {
    const normalized = query.toLowerCase();
    const kind: QueryKind =
      normalized.includes("max(greatest(") || normalized.includes("jsonb_typeof(")
        ? "historical_aggregate"
        : normalized.includes('"busabase_agent_session_commands"')
          ? "command_hydration"
          : normalized.includes("octet_length(")
            ? "event_page_metadata"
            : normalized.includes("journal_head") && normalized.includes("case when")
              ? "observer_metadata"
              : normalized.startsWith("select") &&
                  normalized.includes('"busabase_agent_session_events"')
                ? "event_page_payload"
                : /^(insert|update|delete|begin|commit|rollback|savepoint|release)/.test(normalized)
                  ? "write_or_transaction"
                  : "other";
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    totalStatements++;
  },
};
let database: DbInstance;
let producerDatabase: DbInstance;
let client: PGlite | undefined;
let subscriberPg: postgres.Sql | undefined;
let producerPg: postgres.Sql | undefined;
let admin: postgres.Sql | undefined;
let databaseName: string | undefined;
let databaseCreated = false;
const failures: unknown[] = [];
const controllers = new Set<AbortController>();
const runningReaders = new Set<Promise<void>>();
const originalInfo = console.info;
let diagnosticRecords = 0;
const round = (value: number) => Math.round(value * 1_000) / 1_000;
const queryDifference = (before: Map<QueryKind, number>) =>
  Object.fromEntries(
    [...counts]
      .map(([kind, value]) => [kind, value - (before.get(kind) ?? 0)])
      .filter(([, value]) => value !== 0),
  );
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const run = <T>(db: DbInstance, operation: () => Promise<T>) =>
  runWithBusabaseContext(
    {
      db: db as BusabaseDatabase,
      ...scope,
      isSpaceManager: true,
    },
    operation,
  );
const metricsAreZero = () =>
  Object.values(getAgentSessionObserverMetrics()).every((value) => value === 0);

async function until(predicate: () => boolean, timeoutMs: number, explanation: string) {
  const deadline = performance.now() + timeoutMs;
  while (!predicate()) {
    assert(performance.now() < deadline, explanation);
    await sleep(10);
  }
}
function latencySummary(values: number[]) {
  assert(values.length > 0, "A latency phase must receive actual events");
  const sorted = [...values].sort((a, b) => a - b);
  return {
    samples: values.length,
    medianMs: round(sorted[Math.floor(sorted.length / 2)] ?? 0),
    p95Ms: round(sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0),
    maxMs: round(sorted.at(-1) ?? 0),
  };
}

interface FixtureSession {
  id: string;
  mode: Mode;
  head: number;
  writer?: AgentSessionWriterLease;
}
async function createFixture(mode: Mode): Promise<FixtureSession> {
  const id = `ags_observation_verify_${mode}_${randomBytes(4).toString("hex")}`;
  const now = new Date().toISOString();
  const session: AgentSessionVO = {
    id,
    slug: "synthetic:observation-verification",
    agentName: "Synthetic event producer",
    transport: "remote-websocket",
    status: "idle",
    createdAt: now,
    lastActivityAt: now,
    error: null,
    title: null,
    modelOption: null,
  };
  if (mode === "supervised") {
    // Creation is opt-in, but no host/supervisor is started. Disable before any
    // subscriber so its independent work cannot pollute follower accounting.
    process.env.BUSABASE_AGENT_SUPERVISOR_ENABLED = "true";
    try {
      await run(producerDatabase, () => createJournalSession(session, scope));
    } finally {
      process.env.BUSABASE_AGENT_SUPERVISOR_ENABLED = "false";
    }
  } else await run(producerDatabase, () => persistSessionCreated(session, scope));
  await producerDatabase.transaction(async (tx) => {
    await tx.execute(sql`insert into busabase_agent_session_events (id, session_id, seq, kind, payload)
      select ${id} || '_' || n, ${id}, n, 'acpUpdate',
      jsonb_build_object('acpUpdate', jsonb_build_object('sessionUpdate', 'agent_message_chunk',
        'text', repeat('x', 200), '_meta', jsonb_build_object('buda.im', jsonb_build_object('seq', n))))
      from generate_series(1, 100000) n`);
    if (mode === "supervised")
      await tx.update(sessions).set({ journalHead: 100_000 }).where(eq(sessions.id, id));
  });
  await producerDatabase.execute(sql`analyze busabase_agent_session_events`);
  const fixture: FixtureSession = { id, mode, head: 100_000 };
  if (mode === "supervised") {
    const writer = await run(producerDatabase, () =>
      claimWriterLease(id, `writer_${randomBytes(4).toString("hex")}`, 300, scope),
    );
    assert(writer, "Synthetic supervised producer must acquire a real writer lease");
    fixture.writer = writer;
  }
  return fixture;
}

const cases: Record<string, unknown>[] = [];
async function verifyCase(fixture: FixtureSession, subscribers: number) {
  assert(metricsAreZero(), "No prior observer may remain before this case");
  const signal = new AbortController();
  controllers.add(signal);
  const expected = new Map<number, string>();
  const committedAt = new Map<number, number>();
  const received = Array.from({ length: subscribers }, () => new Map<number, number>());
  const readFailures: unknown[] = [];
  const readers = received.map((events) => {
    const reader = run(database, async () => {
      for await (const event of subscribeAgentSession(fixture.id, fixture.head, signal.signal)) {
        assert(
          event.seq > fixture.head || expected.has(event.seq),
          "Unexpected historic event in tail-only follow",
        );
        assert(!events.has(event.seq), "A subscriber must not receive a durable sequence twice");
        assert(event.acpUpdate !== null && typeof event.acpUpdate === "object");
        assert.equal(
          Reflect.get(event.acpUpdate, "text"),
          expected.get(event.seq),
          "Delivered content must equal the committed synthetic payload",
        );
        events.set(event.seq, performance.now());
      }
    }).catch((error: unknown) => {
      readFailures.push(error);
      signal.abort();
    });
    runningReaders.add(reader);
    void reader.finally(() => runningReaders.delete(reader));
    return reader;
  });
  let legacyLease: AgentSessionLease | undefined;
  let result: Record<string, unknown> | undefined;
  const caseFailures: unknown[] = [];
  try {
    await until(
      () => getAgentSessionObserverMetrics().observers === 1,
      5_000,
      "All tabs should share one real observer",
    );
    await sleep(warmupMs);
    assert.equal(readFailures.length, 0, "Idle subscribers must remain connected");
    assert.equal(getAgentSessionObserverMetrics().observers, 1);
    counts.clear();
    const startSql = totalStatements;
    const cpu = process.cpuUsage();
    const rssBefore = process.memoryUsage().rss;
    const loop = monitorEventLoopDelay({ resolution: 10 });
    loop.enable();
    const started = performance.now();
    console.log(
      JSON.stringify({ stage: "steady_start", engine, mode: fixture.mode, subscribers, sampleMs }),
    );
    const heartbeat = setInterval(
      () =>
        console.log(
          JSON.stringify({
            stage: "steady_progress",
            engine,
            mode: fixture.mode,
            subscribers,
            elapsedMs: Math.round(performance.now() - started),
          }),
        ),
      15_000,
    );
    try {
      await sleep(sampleMs);
    } finally {
      clearInterval(heartbeat);
      loop.disable();
    }
    const elapsedMs = performance.now() - started;
    const steadyQueries = Object.fromEntries(counts);
    const metadataQueries = counts.get("observer_metadata") ?? 0;
    assert(
      metadataQueries <= Math.ceil((elapsedMs * 0.6) / 1_000),
      "Shared idle metadata budget exceeded",
    );
    assert.equal(
      totalStatements - startSql,
      metadataQueries,
      `Idle following must not hydrate events, commands, or full runtime: ${JSON.stringify(steadyQueries)}`,
    );
    assert.equal(counts.get("historical_aggregate") ?? 0, 0);
    assert.equal(counts.get("command_hydration") ?? 0, 0);
    const usage = process.cpuUsage(cpu);
    result = {
      mode: fixture.mode,
      subscribers,
      initialHistoryEvents: 100_000,
      headAtStart: fixture.head,
      warmupMs,
      sampleMs,
      elapsedMs: round(elapsedMs),
      queries: steadyQueries,
      statementsPerSecond: round((metadataQueries * 1_000) / elapsedMs),
      cpuMs: round((usage.user + usage.system) / 1_000),
      rssBefore,
      rssAfter: process.memoryUsage().rss,
      eventLoopP95Ms: round(loop.percentile(95) / 1e6),
      smokeCountRounding:
        sampleMs < 60_000
          ? "ceil(0.6 * measured seconds); only a 60s run establishes the sustained budget"
          : undefined,
    };

    if (fixture.mode === "legacy") {
      const lease = await run(producerDatabase, () =>
        acquireSessionLease(fixture.id, `turn_${randomBytes(4).toString("hex")}`, 45, scope),
      );
      assert(lease, "Synthetic legacy producer must acquire a fenced turn lease");
      legacyLease = lease;
    }
    const append = async (db: DbInstance, phase: string) => {
      const seq = fixture.head + 1;
      const text = `synthetic-observation:${fixture.id}:${phase}:${seq}`;
      expected.set(seq, text);
      const event = {
        kind: "acpUpdate" as const,
        acpUpdate: { sessionUpdate: "agent_message_chunk", text },
        at: new Date().toISOString(),
      };
      if (fixture.mode === "legacy") {
        assert(legacyLease);
        assert(
          await run(db, () =>
            persistSessionEvents([{ ...event, sessionId: fixture.id, seq }], legacyLease, scope),
          ),
        );
      } else {
        assert(fixture.writer);
        const writer = fixture.writer;
        const appended = await run(db, () =>
          appendJournalEvents(
            fixture.id,
            [{ identity: `${fixture.id}:synthetic:${seq}`, event }],
            writer,
            scope,
          ),
        );
        assert.equal(appended.outcome, "committed");
        assert("events" in appended && appended.events[0]?.seq === seq);
      }
      committedAt.set(seq, performance.now());
      fixture.head = seq;
      return seq;
    };
    const latenciesFor = (sequences: number[]) =>
      received.flatMap((delivery) =>
        sequences.map((seq) => {
          const at = delivery.get(seq);
          const committed = committedAt.get(seq);
          assert(
            at !== undefined && committed !== undefined,
            "Every subscriber must receive every committed synthetic event",
          );
          return Math.max(0, at - committed);
        }),
      );

    // A separate Drizzle identity (and a separate PG client/connection) cannot
    // issue a local wake for this observer. Redis is disabled intentionally.
    const beforeIdleQueries = new Map(counts);
    const idleSeq = await append(producerDatabase, "idle-fallback");
    await until(
      () => received.every((delivery) => delivery.has(idleSeq)),
      3_000,
      "Idle fallback must discover the real producer commit",
    );
    const idleLatency = latencySummary(latenciesFor([idleSeq]));
    assert(idleLatency.maxMs <= 2_500, "Idle-first committed event exceeded2.5s fallback contract");
    result.idleFirstEvent = {
      ...idleLatency,
      queries: queryDifference(beforeIdleQueries),
      producer:
        engine === "postgres"
          ? "separate_real_pg_client_redis_disabled"
          : "separate_drizzle_identity_shared_pglite_redis_disabled",
    };

    const activeSeqs: number[] = [];
    const beforeActiveQueries = new Map(counts);
    for (let index = 0; index < 20; index++) {
      activeSeqs.push(await append(database, "active-post-commit-hint"));
      await sleep(80);
    }
    await until(
      () => received.every((delivery) => activeSeqs.every((seq) => delivery.has(seq))),
      3_000,
      "Active hints must deliver all committed events",
    );
    const activeLatency = latencySummary(latenciesFor(activeSeqs));
    assert(activeLatency.p95Ms <= 750, "Actual active delivery p95 exceeded750ms");
    result.activeDelivery = {
      ...activeLatency,
      queries: queryDifference(beforeActiveQueries),
      producer: "actual_store_with_same_process_scoped_post_commit_hint",
      committedEvents: activeSeqs.length,
    };
    result.deliveredPerSubscriber = received.map((delivery) => delivery.size);
    assert(
      received.every((delivery) => delivery.size === expected.size),
      "No duplicate or missing synthetic events",
    );
  } catch (error) {
    caseFailures.push(error);
  } finally {
    signal.abort();
    await Promise.allSettled(readers);
    controllers.delete(signal);
  }
  await until(
    metricsAreZero,
    5_000,
    "Cancellation must release every real observer/cache/IO reference",
  );
  const afterCancelSql = totalStatements;
  await sleep(2_200);
  assert.equal(
    totalStatements,
    afterCancelSql,
    "No observer SQL may occur after cancellation settles",
  );
  if (legacyLease)
    await run(producerDatabase, () =>
      releaseSessionLease(fixture.id, legacyLease.ownerId, legacyLease.fencingToken, scope),
    );
  if (readFailures.length || caseFailures.length)
    throw new AggregateError(
      [...caseFailures, ...readFailures],
      "Actual observation acceptance failed",
    );
  assert(result);
  result.afterCancelMetrics = getAgentSessionObserverMetrics();
  result.postCancelObservationMs = 2_200;
  cases.push(result);
  console.log(JSON.stringify({ stage: "case_complete", engine, ...result }));
}

const report: Record<string, unknown> = {
  kind: "actual_agent_session_observation_acceptance",
  createdAt: new Date().toISOString(),
  engine,
  node: process.version,
  sampleMs,
  warmupMs,
  supervisorEnabled: false,
  redisEnabled: false,
  queryAccounting:
    "Drizzle-issued statements; driver transaction control may be unlogged. Latency-phase categories include producer writes plus observer reads; steady idle isolates follower reads.",
  exclusions: [
    "browser/rendering",
    "host authorization",
    "supervisor scanning/renewal",
    "external model/provider",
    "PostgreSQL server CPU",
    "console.info formatting/output",
  ],
};
try {
  const migrationsFolder = path.resolve(
    import.meta.dirname,
    "../../../apps/busabase/src/db/migrations",
  );
  if (engine === "postgres") {
    const adminFile = process.env.SESSION_OBSERVATION_VERIFY_ADMIN_FILE;
    if (adminFile)
      assert(adminFile.startsWith("/tmp/"), "Admin file must be a private temporary fixture file");
    const adminUrl =
      process.env.SESSION_OBSERVATION_VERIFY_ADMIN_URL ??
      (adminFile ? (await readFile(adminFile, "utf8")).trim() : "");
    const url = new URL(adminUrl);
    assert(["postgres:", "postgresql:"].includes(url.protocol));
    assert(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
    assert(url.pathname === "/postgres" && !url.search && !url.hash);
    admin = postgres(url.href, { max: 1, prepare: false, onnotice: () => {} });
    databaseName = `formula_acceptance_observation_verify_${process.pid}_${randomBytes(4).toString("hex")}`;
    assert(databasePattern.test(databaseName));
    await admin.unsafe(`create database "${databaseName}"`);
    databaseCreated = true;
    url.pathname = `/${databaseName}`;
    subscriberPg = postgres(url.href, { max: 4, prepare: false, onnotice: () => {} });
    producerPg = postgres(url.href, { max: 2, prepare: false, onnotice: () => {} });
    database = drizzlePostgres({ client: subscriberPg, schema, logger });
    producerDatabase = drizzlePostgres({ client: producerPg, schema, logger });
    await migratePostgres(database, { migrationsFolder });
    report.databaseVersion = (await subscriberPg`select version()`)[0]?.version;
  } else {
    client = await PGlite.create({ extensions: { pg_trgm } });
    database = drizzlePglite({ client, schema, logger });
    producerDatabase = drizzlePglite({ client, schema, logger });
    await migratePglite(database, { migrationsFolder });
    report.databaseVersion = (
      await client.query<{ version: string }>("select version()")
    ).rows[0]?.version;
    report.exclusions = (report.exclusions as string[]).filter(
      (value) => value !== "PostgreSQL server CPU",
    );
  }
  console.info = () => {
    diagnosticRecords++;
  };
  for (const mode of ["legacy", "supervised"] as const) {
    const fixture = await createFixture(mode);
    for (const subscribers of [1, 10]) await verifyCase(fixture, subscribers);
    if (fixture.writer) {
      const writer = fixture.writer;
      assert(await run(producerDatabase, () => releaseWriterLease(fixture.id, writer, scope)));
    }
  }
  report.cases = cases;
  report.diagnosticRecordsWithNullSink = diagnosticRecords;
  report.processMaxRssKiB = process.resourceUsage().maxRSS;
  report.finalObserverMetrics = getAgentSessionObserverMetrics();
} catch (error) {
  failures.push(error);
} finally {
  for (const controller of controllers) controller.abort();
  await Promise.allSettled([...runningReaders]);
  console.info = originalInfo;
  const closed = await Promise.allSettled([
    subscriberPg?.end({ timeout: 5 }),
    producerPg?.end({ timeout: 5 }),
    client?.close(),
  ]);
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
  for (const [key, value] of Object.entries(previousEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
if (failures.length)
  throw new AggregateError(failures, "Observation verification or fixture cleanup failed");
const output = process.env.SESSION_OBSERVATION_VERIFY_OUTPUT;
if (output) {
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
}
console.log(
  JSON.stringify({
    stage: "complete",
    engine,
    caseCount: cases.length,
    sampleMs,
    allChecksPassed: true,
  }),
);
