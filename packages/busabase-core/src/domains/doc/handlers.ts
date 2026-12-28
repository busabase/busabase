import "server-only";

import { ORPCError } from "@orpc/server";
import { createDocInputSchema } from "busabase-contract/domains/doc/contract";
import type { ChangeRequestVO, NodeVO } from "busabase-contract/types";
import { and, desc, eq, isNull, lt } from "drizzle-orm";
import { storage } from "openlib/storage";
import type { z } from "zod";
import {
  assertContextCreationAllowed,
  getContextSpaceId,
  resolveActorId,
  runWithContextCreationGuard,
} from "../../context";
import { getDb } from "../../db";
import {
  busabaseCommits,
  busabaseNodes,
  busabaseOperations,
  type CommitPO,
  type NodePO,
  type OperationPO,
} from "../../db/schema";
// Doc handlers consume the kernel substrate one-way (no cycle). Doc is storage-backed,
// so it owns no DB tables — its body lives in object storage.
import { parseCommitPayload } from "../../logic/commit-payload-schemas";
import { CURRENT_USER_ID, id, now, rootNodeIdForSpace } from "../../logic/kernel";
import { type MaterializeArgs, registerMaterializer } from "../../logic/materialize";
import {
  buildNodeVisibilityCondition,
  createTimeVisibilityMetadata,
  hasNodePermission,
  initializeNodeAcl,
  shouldAutoMerge,
} from "../../logic/node-acl";
import { upsertNodeContentProjection } from "../../logic/node-content";
import { assertContainerParent, invalidParentNodeType } from "../../logic/node-parent";
import { resolveVisibleNodeOfTypes } from "../../logic/node-resolve";
import { registerNodeRuntime } from "../../logic/node-runtime";
import {
  findActiveNodeByTypeAndSlug,
  isNodeSlugUniqueViolation,
  NODE_SLUG_CONFLICT_REASON,
  nodeSlugConflict,
} from "../../logic/node-slug";
import { assertNodeStorageId } from "../../logic/node-storage-key";
import { ensureReady } from "../../logic/seed";
import {
  loadNodesByIds,
  type MergeCtx,
  recordMergedNodeCreate,
  recordPendingNodeCreate,
  toNodeVO,
} from "../../logic/store";
import { syncDocAssetUsages } from "../assets/handlers";
import {
  READ_LINES_MAX_LINES,
  READ_LINES_MAX_RESPONSE_BYTES,
} from "../assets/logic/asset-grep-logic";

interface DocVO {
  node: NodeVO;
  storagePrefix: string;
  body: string;
}

const docStoragePrefix = (nodeId: string) => {
  assertNodeStorageId(nodeId);
  return `busabase/nodes/${nodeId}/doc/`;
};
// Exported so `logic/grep.ts`'s Docs adapter (Unified Grep P2a) can address
// the exact same storage object `readDocBody` reads, without depending on
// this module's swallow-to-empty error handling below (see `readDocBody`'s
// comment) — grep's honest-coverage contract needs a genuine storage failure
// to surface as `coverage.nodes.errored`, not silently read as an empty body.
export const docBodyKey = (nodeId: string) => `${docStoragePrefix(nodeId)}doc.md`;

export const writeDocBody = async (nodeId: string, body: string) => {
  await storage.uploadFileToKey(
    Buffer.from(body, "utf8"),
    docBodyKey(nodeId),
    "text/markdown; charset=utf-8",
  );
};

/**
 * A Doc body is written unbounded today, and every edit's full body is also
 * duplicated into `busabase_commits.payload.body` forever (no pruning) — this
 * cap only bounds the SIZE of any one snapshot, not the count of them; it
 * doesn't solve unbounded history growth over many edits, only the
 * pathological single-huge-Doc case. ~300,000 bytes comfortably covers
 * ~100,000 CJK characters (≈3 bytes/char in UTF-8) — generous for a "Doc"
 * (a wiki page / spec / meeting note), well short of book-length content.
 * Checked in bytes (not JS string `.length`, which counts UTF-16 code units)
 * so multi-byte content isn't under-counted, mirroring `putText`'s
 * `INLINE_TEXT_MAX_BYTES` check in `asset-texts-logic.ts`.
 */
const DOC_BODY_MAX_BYTES = 300_000;

const docNotFound = (nodeIdOrSlug: string) =>
  new ORPCError("NOT_FOUND", { message: `Doc not found: ${nodeIdOrSlug}` });

// Exported so `domains/rich-node/handlers.ts`'s unified `updateNodeContent`
// (`PUT /nodes/{nodeId}/content`) can reuse the same cap for the `doc` kind,
// rather than redefining it — one limit, one comment explaining it.
export const assertDocBodySize = (body: string): void => {
  const byteLength = Buffer.byteLength(body, "utf8");
  if (byteLength > DOC_BODY_MAX_BYTES) {
    throw new ORPCError("PAYLOAD_TOO_LARGE", {
      message: `Doc body is ${byteLength} bytes, exceeding the ${DOC_BODY_MAX_BYTES}-byte limit (~100,000 CJK characters). Split large content across multiple Docs.`,
    });
  }
};

// Swallows a missing/failed read to an empty body — the right default for
// this module's own callers (a Doc node can legitimately have no body object
// yet). Grep and `nodes.readLines` (`logic/node-content.ts`) deliberately do
// NOT reuse this swallow, since a storage error
// there must surface as a real error, not a clean "scanned, empty, no match".
const readDocBody = async (nodeId: string) =>
  (await storage.getObject(docBodyKey(nodeId)).catch(() => Buffer.from(""))).toString("utf8");

/**
 * Split a text blob into lines with the same convention the assets grep
 * adapter's `iterateLinesFromFile` (Node's `readline`) uses: a trailing `\n`
 * does not create a phantom empty final line, `\r\n` is normalized to `\n`,
 * and an empty body is zero lines (not one empty line) — so a Doc's reported
 * line numbers match what `docs.get` + a text editor would show. Relocated
 * here from `logic/grep.ts`. Now the one line-splitting convention shared by
 * the grep scanner, `nodes.readLines`, and the demo store.
 */
export const splitDocLines = (body: string): string[] => {
  if (body.length === 0) return [];
  const raw = body.split("\n");
  if (body.endsWith("\n")) raw.pop(); // trailing "\n" does not add a phantom empty last line
  return raw.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
};

export interface DocLinesResult {
  lines: string[];
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
}

/**
 * Clamp + slice an already-split Doc body (`splitDocLines`'s output) down to
 * `[startLine, endLine]`, applying the SAME numeric caps `assets.readTextLines`
 * uses (`READ_LINES_MAX_LINES` / `READ_LINES_MAX_RESPONSE_BYTES`, imported
 * from `asset-grep-logic.ts` rather than redefined, so the two endpoints can
 * never silently drift apart).
 *
 * Pure and synchronous, unlike `readAssetTextLines` — Docs are KB-scale and
 * read/split in full up front (no checkpoints / byte-range storage reads;
 * see `readNodeLines` in `logic/node-content.ts`), so this is a plain
 * in-memory array slice. That also lets it be shared by BOTH the real
 * storage-backed `readNodeLines` AND the stateless demo router (`logic/demo-store.ts`,
 * whose seed Doc body is already fully in memory) — one clamp/cap/truncated
 * implementation, not two.
 *
 * `truncated` semantics deliberately differ slightly from
 * `readAssetTextLines`'s: it is `true` whenever a CAP (too many lines
 * requested, or the response byte budget) prevented returning everything
 * asked for — not merely because the request ran past EOF. A request that is
 * satisfied in full, right up to the Doc's last real line, is not
 * "truncated" even though `endLine` gets clamped down to `totalLines`
 * (mirrors `readAssetTextLines`'s own "reports truncated: false when the
 * requested range reaches exactly EOF" regression test).
 */
export const sliceDocLinesRange = (
  lines: string[],
  startLine: number,
  endLine: number,
): DocLinesResult => {
  const requestedStart = Math.max(1, startLine);
  let requestedEnd = Math.max(requestedStart, endLine);
  let lineCountCapped = false;
  if (requestedEnd - requestedStart + 1 > READ_LINES_MAX_LINES) {
    requestedEnd = requestedStart + READ_LINES_MAX_LINES - 1;
    lineCountCapped = true;
  }

  const totalLines = lines.length;
  if (totalLines === 0) {
    return {
      lines: [],
      startLine: requestedStart,
      endLine: requestedEnd,
      totalLines,
      truncated: false,
    };
  }

  const clampedStart = Math.min(requestedStart, totalLines);
  const clampedEnd = Math.min(requestedEnd, totalLines);

  const collected: string[] = [];
  let bytesCollected = 0;
  let byteCapHit = false;
  for (let line = clampedStart; line <= clampedEnd; line++) {
    const text = lines[line - 1];
    const lineBytes = Buffer.byteLength(text, "utf8") + 1; // +1 for the newline, mirrors readAssetTextLines
    // Byte cap hit — but always keep at least the first collected line, even
    // if it alone exceeds the cap (never return nothing).
    if (bytesCollected + lineBytes > READ_LINES_MAX_RESPONSE_BYTES && collected.length > 0) {
      byteCapHit = true;
      break;
    }
    collected.push(text);
    bytesCollected += lineBytes;
  }

  return {
    lines: collected,
    startLine: clampedStart,
    endLine: collected.length > 0 ? clampedStart + collected.length - 1 : clampedStart,
    totalLines,
    truncated: byteCapHit || lineCountCapped,
  };
};

const getDocNode = async (nodeIdOrSlug: string) => {
  const db = await getDb();
  const spaceId = getContextSpaceId();
  // Node ACL: hidden docs resolve to null — indistinguishable from absent.
  const visible = buildNodeVisibilityCondition(db);
  const [byId] = await db
    .select()
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.id, nodeIdOrSlug),
        eq(busabaseNodes.spaceId, spaceId),
        isNull(busabaseNodes.archivedAt),
        visible,
      ),
    )
    .limit(1);
  const [node] =
    byId && byId.type === "doc"
      ? [byId]
      : await db
          .select()
          .from(busabaseNodes)
          .where(
            and(
              eq(busabaseNodes.slug, nodeIdOrSlug),
              eq(busabaseNodes.spaceId, spaceId),
              eq(busabaseNodes.type, "doc"),
              isNull(busabaseNodes.archivedAt),
              visible,
            ),
          )
          .limit(1);
  return node ?? null;
};

const toDocVO = async (node: NodePO): Promise<DocVO> => {
  const nodeMap = await loadNodesByIds([node.id]);
  const nodeVO = nodeMap.get(node.id) ?? toNodeVO(node, null);
  return {
    node: nodeVO,
    storagePrefix: docStoragePrefix(node.id),
    body: await readDocBody(node.id),
  };
};

/**
 * `docs.create`'s parent: the space root when omitted, otherwise a node id OR a
 * folder slug (the same id-or-slug convention as `nodes.get`). An id is looked
 * up directly, as it always was; anything else goes through the shared node
 * resolver among folders, and a ref naming a visible node of another type is
 * the same 422 `assertContainerParent` gives an id.
 */
const resolveDocParentNode = async (
  db: Awaited<ReturnType<typeof getDb>>,
  parentNodeRef: string | undefined,
): Promise<NodePO> => {
  const spaceId = getContextSpaceId();
  const parentNodeId = parentNodeRef ?? rootNodeIdForSpace(spaceId);
  const [byId] = await db
    .select()
    .from(busabaseNodes)
    .where(and(eq(busabaseNodes.id, parentNodeId), eq(busabaseNodes.spaceId, spaceId)))
    .limit(1);
  if (byId || !parentNodeRef) return assertContainerParent(byId, "doc", parentNodeId);
  const bySlug = await resolveVisibleNodeOfTypes(parentNodeRef, ["folder"], (other) =>
    invalidParentNodeType("doc", other.type),
  ).catch((error: unknown) => {
    if (error instanceof ORPCError && error.code === "NOT_FOUND") return undefined;
    throw error;
  });
  return assertContainerParent(bySlug, "doc", parentNodeRef);
};

/**
 * A `docs.create` whose slug is already taken by a Doc in the SAME folder.
 *
 * Deliberately idempotent for a true retry (a client that timed out and sent
 * the same request again gets the Doc it created, not an error). But only when
 * the retry IS the same request — same name and same body. It used to return
 * the existing Doc for ANY name/body, marked `materialized: true`, so a caller
 * that picked a taken slug saw "created" while its name and body were silently
 * dropped. A different submission is a conflict that names the existing Doc.
 * Same rule as `bases.create`'s retry shortcut (`createBase` in record-ops.ts).
 */
const existingDocForRetry = async (
  existing: NodePO,
  parentNodeId: string,
  parsed: { slug: string; name: string; body: string },
): Promise<DocVO> => {
  if (existing.parentId !== parentNodeId) throw nodeSlugConflict("doc", parsed.slug);
  const doc = await toDocVO(existing);
  if (doc.node.name === parsed.name && doc.body === parsed.body) return doc;
  throw new ORPCError("CONFLICT", {
    message:
      `A doc with slug "${parsed.slug}" already exists in this folder (${existing.id}, "${existing.name}") ` +
      `with a different ${doc.node.name === parsed.name ? "body" : "name"}. ` +
      `To change it use PUT /nodes/${existing.id}/content; to create another doc choose a different slug.`,
    data: {
      reason: NODE_SLUG_CONFLICT_REASON,
      nodeType: "doc",
      slug: parsed.slug,
      existingNodeId: existing.id,
    },
  });
};

export const createDoc = async (
  input: z.input<typeof createDocInputSchema>,
): Promise<(DocVO & { materialized: true }) | (ChangeRequestVO & { materialized: false })> => {
  await ensureReady();
  const db = await getDb();
  const parsed = createDocInputSchema.parse(input);
  assertDocBodySize(parsed.body);
  const parentNode = await resolveDocParentNode(db, parsed.parentNodeId);
  const existing = await getDocNode(parsed.slug);
  if (existing) {
    return {
      ...(await existingDocForRetry(existing, parentNode.id, parsed)),
      materialized: true as const,
    };
  }

  // Permission-aware default: merge immediately if the actor has `write` on
  // the parent node; otherwise (or with explicit `autoMerge: false`) propose
  // the Doc as a pending node_create ChangeRequest instead.
  const autoMerge = shouldAutoMerge(
    parsed.autoMerge,
    await hasNodePermission(parentNode.id, "write"),
  );

  if (!autoMerge) {
    const changeRequest = await recordPendingNodeCreate({
      nodeType: "doc",
      slug: parsed.slug,
      name: parsed.name,
      description: parsed.description,
      parentNodeId: parentNode.id,
      body: parsed.body,
      // Rides the proposal: `materializeDocNode` copies `fields.metadata` onto
      // the row at merge time, where `initializeNodeAcl` promotes it.
      metadata: createTimeVisibilityMetadata(parsed.visibility),
      message: parsed.message?.trim() || `Create doc ${parsed.name}`,
      submittedBy: resolveActorId(CURRENT_USER_ID),
    });
    return { ...changeRequest, materialized: false as const };
  }

  await assertContextCreationAllowed({ nodes: 1 });

  const nodeId = id("nod");
  const createdAt = now();
  try {
    await runWithContextCreationGuard({ nodes: 1 }, async () => {
      await db.insert(busabaseNodes).values({
        // Direct-materialization fast path: this insert never reaches
        // `mergeNodeCreate`, so the creator has to be stamped here too.
        createdBy: resolveActorId(CURRENT_USER_ID),
        id: nodeId,
        parentId: parentNode.id,
        type: "doc",
        slug: parsed.slug,
        name: parsed.name,
        description: parsed.description,
        // `initializeNodeAcl` below promotes `metadata.visibility` into the
        // `explicit_visibility` column (and strips it from the bag).
        metadata: createTimeVisibilityMetadata(parsed.visibility),
        position: 0,
        createdAt,
        updatedAt: createdAt,
      });
    });
  } catch (error) {
    if (isNodeSlugUniqueViolation(error)) {
      const concurrent = await findActiveNodeByTypeAndSlug(db, {
        nodeType: "doc",
        slug: parsed.slug,
      });
      if (concurrent) {
        return {
          ...(await existingDocForRetry(concurrent, parentNode.id, parsed)),
          materialized: true as const,
        };
      }
      throw nodeSlugConflict("doc", parsed.slug);
    }
    throw error;
  }
  // No synthesized `# {name}` heading here — the detail page already renders
  // the doc's name as its own page-level <h1>; duplicating it into the body
  // put two identically-named headings on one page (a11y/strict-mode bug).
  // An empty body renders the dedicated "This document is empty" placeholder.
  await writeDocBody(nodeId, parsed.body ?? "");
  // A Doc created WITH a body can already embed images (a package install writes
  // the whole body on create, and so does any API caller), and the usage row is
  // what makes those images readable: `resolveAssetContent` grants a read only
  // through a usage the caller can see. Indexing on update alone left a
  // create-time body's images invisible to anyone the asset ACL applies to.
  await syncDocAssetUsages(nodeId, parsed.body ?? "");
  // The body is in hand: index it as written rather than reading it back.
  await upsertNodeContentProjection(db, {
    nodeId,
    spaceId: getContextSpaceId(),
    nodeType: "doc",
    text: parsed.body ?? "",
  });
  await initializeNodeAcl(
    db,
    getContextSpaceId(),
    nodeId,
    parentNode.id,
    resolveActorId(CURRENT_USER_ID),
  );

  const [node] = await db.select().from(busabaseNodes).where(eq(busabaseNodes.id, nodeId)).limit(1);
  if (!node) {
    throw new Error("Failed to create doc node");
  }
  // Record the create as an auto-merged structural ChangeRequest (audit + history
  // + rollback), replacing the old bespoke `doc.created` audit action.
  await recordMergedNodeCreate({
    nodeId,
    nodeType: "doc",
    slug: node.slug,
    name: node.name,
    description: node.description,
    parentNodeId: parentNode.id,
    message: parsed.message?.trim() || `Create doc ${node.name}`,
    submittedBy: resolveActorId(CURRENT_USER_ID),
  });
  return { ...(await toDocVO(node)), materialized: true as const };
};

export const getDoc = async (nodeIdOrSlug: string): Promise<DocVO> => {
  await ensureReady();
  const node = await getDocNode(nodeIdOrSlug);
  if (!node) {
    throw docNotFound(nodeIdOrSlug);
  }
  return toDocVO(node);
};

// `readDocLines` is gone with `GET /docs/{nodeId}/lines`. It resolved
// `type: "doc"` only, so once grep began reporting html/whiteboard/workflow
// matches it was pointing agents at lines they could not then read. Replaced
// by the type-agnostic `readNodeLines` (`logic/node-content.ts`), which reads
// through the same node-content registry grep scans, so the two can never
// disagree about what "line 3" is.

// `listDocs` is gone with `GET /docs`. It read EVERY Doc's body out of object
// storage to answer "which Docs exist" — the N+1 the unified summary list
// (`logic/nodes.ts`'s `listNodeSummaries`) exists to remove. `getDoc` below is
// still the one place a Doc body is hydrated, one Doc at a time.
//
// `updateDocBody` and `createDocChangeRequest` are gone: both write paths were
// unified into `domains/rich-node/handlers.ts`'s `updateNodeContent`
// (`PUT /nodes/{nodeId}/content`), which handles `{ kind: "doc" }` the same
// way alongside whiteboard/workflow/html — see that file and
// `apps/busabase/content/spec/node-content-storage.md` (D3). `mergeDocUpdate`
// below is unaffected: the merge dispatcher still routes `doc_update` there.

// node_create materialization for a Doc node: the node + a seeded body file.
// `fields.body` carries a review-first `createDoc` call's initial body through
// the pending change request (see `recordPendingNodeCreate`); the Dashboard's
// generic node_create flow never sets it, so it stays empty (no synthesized
// `# {name}` heading — the detail page already renders the doc's name as its
// own page-level <h1>, and duplicating it into the body put two identically-
// named headings on one page; an empty body renders the dedicated "This
// document is empty" placeholder instead).
export const materializeDocNode = async (ctx: MergeCtx, args: MaterializeArgs): Promise<string> => {
  const { db, timestamp } = ctx;
  const { parentNode, fields } = args;
  const nodeId = id("nod");
  await db.insert(busabaseNodes).values({
    id: nodeId,
    parentId: parentNode.id,
    type: "doc",
    slug: fields.slug as string,
    name: fields.name as string,
    description: fields.description ?? "",
    // Carry the caller's metadata through, same as materializeGenericNode /
    // materializeFolderNode / the file-tree materializer. Dropping it here
    // silently discarded `metadata.visibility` — the node-ACL's only input —
    // so a Doc created as "private" came out workspace-visible with a 200.
    metadata: fields.metadata ?? {},
    position: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const body = (fields.body as string | undefined) ?? "";
  await writeDocBody(nodeId, body);
  // Same reason as the immediate-create path above: a review-first `createDoc`
  // carries its initial body through the pending change request, so the Doc's
  // images exist from its very first merge and must be indexed there. `ctx.db`
  // is the merge transaction — re-acquiring `getDb()` inside it would deadlock
  // the single pglite connection.
  await syncDocAssetUsages(nodeId, body, ctx.db);
  return nodeId;
};

registerMaterializer("doc", materializeDocNode);
registerNodeRuntime("doc", {
  hydrateDetail: async (node) => ({ type: "doc", ...(await getDoc(node.id)) }),
});

/** Changes whose text was not merged yet, so what they replace is what is there now. */
const OPEN_CHANGES: ReadonlySet<string> = new Set([
  "in_review",
  "changes_requested",
  "approved",
  "conflict",
]);

/**
 * The text each document change replaces, by operation id, so a person sees what
 * is different and not the whole document again. Absent when it is not known: a
 * change that never went through, or the first one after the document was made.
 */
export const loadReplacedDocBodies = async (
  db: Pick<Awaited<ReturnType<typeof getDb>>, "select">,
  items: readonly OperationPO[],
  statusOf: (changeRequestId: string) => string | undefined,
): Promise<Map<string, string>> => {
  const updates = items.filter(({ operation, nodeId }) => operation === "doc_update" && nodeId);
  const bodies = await Promise.all(
    updates.map(async (item): Promise<[string, string] | null> => {
      const nodeId = item.nodeId as string;
      const status = statusOf(item.changeRequestId);
      if (status && OPEN_CHANGES.has(status)) {
        const body = await storage.getObject(docBodyKey(nodeId)).catch(() => null);
        return body ? [item.id, body.toString("utf8")] : null;
      }
      if (status !== "merged") return null;
      const [previous] = await db
        .select({ payload: busabaseCommits.payload })
        .from(busabaseOperations)
        .innerJoin(busabaseCommits, eq(busabaseCommits.id, busabaseOperations.headCommitId))
        .where(
          and(
            eq(busabaseOperations.nodeId, nodeId),
            eq(busabaseOperations.operation, "doc_update"),
            eq(busabaseOperations.status, "merged"),
            lt(busabaseOperations.updatedAt, item.updatedAt),
          ),
        )
        .orderBy(desc(busabaseOperations.updatedAt))
        .limit(1);
      const body = previous?.payload.body;
      return typeof body === "string" ? [item.id, body] : null;
    }),
  );
  return new Map(bodies.filter((entry) => entry !== null));
};

// node-targeted merge handler for doc_update: write the proposed body to storage.
export const mergeDocUpdate = async (
  ctx: MergeCtx,
  item: OperationPO,
  node: NodePO,
  headCommit: CommitPO,
) => {
  if (node.type !== "doc") {
    throw new Error(`Invalid doc operation target: ${item.id}`);
  }
  const fields = parseCommitPayload("doc_update", headCommit.payload);
  const body = fields.body ?? "";
  await writeDocBody(node.id, body);
  // Pass the merge executor so the asset-usage sync runs on the SAME transaction
  // (re-acquiring getDb() inside a tx would deadlock the single pglite connection).
  await syncDocAssetUsages(node.id, body, ctx.db);
};
