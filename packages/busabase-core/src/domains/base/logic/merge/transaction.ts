import "server-only";

import { ORPCError } from "@orpc/server";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { getContextSpaceId } from "../../../../context";
import type { getDb } from "../../../../db";
import {
  busabaseBaseFields,
  busabaseBases,
  type ChangeRequestPO,
  type OperationPO,
} from "../../../../db/schema";

type Db = Awaited<ReturnType<typeof getDb>>;
export type ApplyBaseMerge = (
  tx: Db,
  recordsOnly: boolean,
  locksAcquired: () => void,
) => Promise<void>;
const BULK_WRITE_THRESHOLD = 100;
const LOCK_TIMEOUT_MS = 5000;

export const targetsExistingRecord = ({ operation }: OperationPO) =>
  operation === "record_update" || operation === "record_delete" || operation === "record_restore";

const createsRecord = ({ operation }: OperationPO) =>
  operation === "record_create" || operation === "record_variant";

async function lockAutoNumberFields(db: Db, baseId: string) {
  await db
    .select({ id: busabaseBaseFields.id })
    .from(busabaseBaseFields)
    .where(
      and(
        eq(busabaseBaseFields.baseId, baseId),
        eq(busabaseBaseFields.type, "auto_number"),
        isNull(busabaseBaseFields.deletedAt),
      ),
    )
    .orderBy(asc(busabaseBaseFields.id))
    .for("no key update");
}

export async function lockRecordMergeBase(
  db: Db,
  baseId: string,
  operations: readonly OperationPO[],
) {
  const [active] = await db
    .select({ id: busabaseBases.id })
    .from(busabaseBases)
    .where(
      and(
        eq(busabaseBases.id, baseId),
        eq(busabaseBases.spaceId, getContextSpaceId()),
        isNull(busabaseBases.archivedAt),
        isNull(busabaseBases.deletedAt),
      ),
    )
    .for("share");
  if (!active) throw new ORPCError("CONFLICT", { message: "The Base is no longer active." });
  if (operations.some(createsRecord)) await lockAutoNumberFields(db, baseId);
  return new Set([baseId]);
}

export async function runBaseMergeTransaction(
  db: Db,
  request: ChangeRequestPO,
  operations: readonly OperationPO[],
  apply: ApplyBaseMerge,
) {
  const recordsOnly =
    !!request.baseId &&
    operations.every(
      (item) =>
        item.baseId === request.baseId && (createsRecord(item) || targetsExistingRecord(item)),
    );
  const bulk = recordsOnly && operations.length >= BULK_WRITE_THRESHOLD;
  let started = performance.now();
  let acquired: number | undefined;
  let outcome = "failed";
  try {
    await db.transaction(async (transaction) => {
      started = performance.now();
      const tx = transaction as unknown as Db;
      if (recordsOnly) {
        await tx.execute(sql`select set_config('lock_timeout', ${String(LOCK_TIMEOUT_MS)}, true)
          from pg_settings where name = 'lock_timeout' and (setting = '0' or setting::int > ${LOCK_TIMEOUT_MS})`);
      }
      await apply(tx, recordsOnly, () => {
        acquired = performance.now();
      });
    });
    outcome = "committed";
  } catch (error) {
    const failure = error as { code?: string; cause?: { code?: string } } | null;
    const code = failure?.cause?.code ?? failure?.code;
    if (recordsOnly && (code === "55P03" || code === "40P01")) {
      outcome = code === "55P03" ? "lock_timeout" : "deadlock";
      throw new ORPCError("CONFLICT", {
        message: "Base is busy. Retry merging this change request.",
        data: { reason: outcome, retryable: true, changeRequestId: request.id },
      });
    }
    throw error;
  } finally {
    const durationMs = Math.round(performance.now() - started);
    if (bulk || durationMs >= 1000 || outcome === "lock_timeout" || outcome === "deadlock") {
      const log = outcome === "committed" && durationMs < 1000 ? console.info : console.warn;
      log("[busabase] base merge", {
        changeRequestId: request.id,
        baseId: request.baseId,
        operationCount: operations.length,
        outcome,
        durationMs,
        lockPhaseMs: acquired === undefined ? durationMs : Math.round(acquired - started),
      });
    }
  }
}

export async function serializeBulkWrites(db: Db, baseId: string, operationCount: number) {
  if (operationCount < BULK_WRITE_THRESHOLD) return;
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`busabase:bulk:${baseId}`}, 0))`,
  );
}
