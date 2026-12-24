import "server-only";

/**
 * Integrations inside playbook discovery — the half that reads.
 *
 * Two reads, both bounded and both side-effect free:
 *
 * - the caller's integrations, through the host hook (`readContextIntegrations`);
 *   core has no integration tables;
 * - which integrations each skill declares, from its `SKILL.md` frontmatter
 *   (`metadata.integrations`). The text lives in object storage, so every skill's
 *   file is looked up in ONE query and read with bounded concurrency, and the
 *   parsed answer is memoized by the file's content hash: an unchanged skill is
 *   read once per process, an edited one is a new hash.
 *
 * The pure matching lives in `../utils/playbook-integrations.ts`.
 */

import { and, eq, inArray } from "drizzle-orm";
import { storage } from "openlib/storage";
import { readContextIntegrations } from "../../../context";
import type { getDb } from "../../../db";
import { attachments, busabaseAssets, busabaseAssetUsages } from "../../../db/schema";
import { usageOwnerType } from "../../filetree/logic/file-list";
import { readSkillDeclaredIntegrations } from "../../skill/handlers";
import type { IntegrationsRead } from "../utils/playbook-integrations";

type Db = Awaited<ReturnType<typeof getDb>>;

const SKILL_ENTRY_FILE = "SKILL.md";

/** Parallel object-storage reads per call. */
const READ_CONCURRENCY = 8;
/** Parsed declarations kept per process, keyed by content hash. */
const MEMO_MAX_ENTRIES = 5_000;
/** Node ids per `IN (…)` query. */
const ID_BATCH = 500;

const declaredByContent = new Map<string, string[]>();

const remember = (key: string, value: string[]) => {
  if (declaredByContent.size >= MEMO_MAX_ENTRIES) {
    // Oldest insertion first: Map iteration order.
    const oldest = declaredByContent.keys().next().value;
    if (oldest !== undefined) declaredByContent.delete(oldest);
  }
  declaredByContent.set(key, value);
};

/** Test hook: forget every memoized declaration. */
export const clearDeclaredIntegrationsMemo = () => declaredByContent.clear();

/**
 * The integrations each of `nodeIds` (skill nodes the caller can already read)
 * declares. Skills declaring nothing are absent from the map. A skill whose
 * `SKILL.md` cannot be read declares nothing here — logged, never thrown: one
 * broken file must not fail a whole search.
 */
export const loadSkillDeclaredIntegrations = async (
  db: Db,
  spaceId: string,
  nodeIds: readonly string[],
): Promise<Map<string, string[]>> => {
  const result = new Map<string, string[]>();
  const unique = [...new Set(nodeIds)];
  if (unique.length === 0) return result;

  const rows: {
    nodeId: string;
    contentKind: string | null;
    storageKey: string;
    contentHash: string | null;
  }[] = [];
  for (let offset = 0; offset < unique.length; offset += ID_BATCH) {
    rows.push(
      ...(await db
        .select({
          nodeId: busabaseAssetUsages.nodeId,
          contentKind: busabaseAssets.contentKind,
          storageKey: attachments.storageKey,
          contentHash: attachments.contentHash,
        })
        .from(busabaseAssetUsages)
        .innerJoin(busabaseAssets, eq(busabaseAssetUsages.assetId, busabaseAssets.id))
        .innerJoin(attachments, eq(busabaseAssets.attachmentId, attachments.id))
        .where(
          and(
            eq(busabaseAssetUsages.spaceId, spaceId),
            eq(busabaseAssetUsages.ownerType, usageOwnerType("skill")),
            inArray(busabaseAssetUsages.nodeId, unique.slice(offset, offset + ID_BATCH)),
            eq(busabaseAssetUsages.path, SKILL_ENTRY_FILE),
          ),
        )),
    );
  }

  const pending: typeof rows = [];
  for (const row of rows) {
    if (row.contentKind !== "text") continue;
    const memoKey = row.contentHash ? `${row.storageKey}\u0000${row.contentHash}` : null;
    const memo = memoKey ? declaredByContent.get(memoKey) : undefined;
    if (memo) {
      if (memo.length > 0) result.set(row.nodeId, memo);
      continue;
    }
    pending.push(row);
  }

  let next = 0;
  const worker = async () => {
    while (next < pending.length) {
      const row = pending[next++] as (typeof pending)[number];
      let declared: string[] = [];
      try {
        declared = readSkillDeclaredIntegrations(
          (await storage.getObject(row.storageKey)).toString("utf8"),
        );
      } catch (error) {
        console.warn(`[busabase] SKILL.md of ${row.nodeId} not read for integrations:`, error);
        continue;
      }
      // Only content-addressed reads are memoized: without a hash there is no
      // way to tell an edited file from the one remembered.
      if (row.contentHash) remember(`${row.storageKey}\u0000${row.contentHash}`, declared);
      if (declared.length > 0) result.set(row.nodeId, declared);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(READ_CONCURRENCY, pending.length) }, () => worker()),
  );
  return result;
};

/**
 * The caller's integrations, as playbooks report them. `unsupported` when the
 * host has no Integrations; `error` (with a credential-free reason) when its
 * read failed — a search still answers, it just says integrations were not
 * looked at.
 */
export const readPlaybookIntegrations = async (): Promise<IntegrationsRead> => {
  const read = readContextIntegrations();
  if (!read) return { kind: "unsupported" };
  try {
    return { kind: "ok", snapshot: await read };
  } catch (error) {
    console.warn("[busabase] integrations not read for playbooks:", error);
    return { kind: "error", message: "the integrations store did not answer" };
  }
};
