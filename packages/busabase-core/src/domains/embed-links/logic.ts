import "server-only";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { hasApiKeyLevel } from "busabase-contract/access-control/api-key-level";
import type {
  CreatedEmbedLinkVO,
  CreateEmbedLinkDTO,
  EmbedFramePolicyVO,
  EmbedLinksPageVO,
  EmbedLinkVO,
  EmbedTargetType,
  ListEmbedLinksDTO,
  ListEmbedLinksPagedDTO,
} from "busabase-contract/contract/embed-link-schemas";
import {
  EmbedFramePolicyVOSchema,
  EmbedNodeTypeSchema,
  EmbedTargetTypeSchema,
} from "busabase-contract/contract/embed-link-schemas";
import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, or, type SQL } from "drizzle-orm";
import {
  type BusabaseEmbedRecordScope,
  getContextEmbedOrigin,
  getContextSourceProvenance,
  getContextSpaceId,
  resolveActorId,
  resolveEmbedActorState,
  runWithEmbedContext,
} from "../../context";
import { getDb } from "../../db";
import { busabaseBases, busabaseEmbedLinks, busabaseNodes, busabaseRecords } from "../../db/schema";
import { insertAuditEvent } from "../../logic/audit-writer";
import { assertChangeRequestPermission, getChangeRequest } from "../../logic/cr-lifecycle";
import { rootNodeIdForSpace } from "../../logic/kernel";
import { buildBaseVisibilityExists, getEffectiveNodeLevel } from "../../logic/node-acl";
import { getAirApp, readAirAppFile } from "../airapp/handlers";
import { getRecord } from "../base/handlers";
import { EMBED_PUBLIC_ID_PATTERN, EMBED_SECRET_PATTERN } from "./capability";
import type { AirAppEmbedRuntimeVO, ResolvedPolymorphicEmbedVO } from "./types";

export { EMBED_PUBLIC_ID_PATTERN, EMBED_SECRET_PATTERN } from "./capability";

const EMBED_LINK_ID_PREFIX = "emb_";
const EMBED_SECRET_BYTES = 32;
const LOCAL_API_KEY_ID = "local";
const EMBED_LINK_AUDIT_MAX_CANDIDATES = 400;

export const hashEmbedSecret = (secret: string): string =>
  createHash("sha256").update(secret, "utf8").digest("hex");

export const verifyEmbedSecret = (secret: string, expectedHash: string): boolean => {
  const actual = Buffer.from(hashEmbedSecret(secret), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
};

export const isEmbedLinkActive = (
  link: { expiresAt: Date; revokedAt: Date | null },
  at = new Date(),
): boolean => link.revokedAt === null && link.expiresAt.getTime() > at.getTime();

const makePublicId = () => `${EMBED_LINK_ID_PREFIX}${randomBytes(12).toString("base64url")}`;
const makeSecret = () => randomBytes(EMBED_SECRET_BYTES).toString("base64url");

const DESKTOP_FALLBACK_ORIGIN = "http://localhost:15419";

const configuredEmbedOrigin = (): string => {
  // Host-injected first (see `BusabaseContext.embedOrigin`). The env fallback
  // is the open-source Desktop host's own default and must never become
  // Cloud's: Cloud resolves its app URL through `appConfig` and injects it.
  const configured = new URL(
    getContextEmbedOrigin() || process.env.NEXT_PUBLIC_APP_URL || DESKTOP_FALLBACK_ORIGIN,
  );
  const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(configured.hostname);
  if (configured.protocol !== "https:" && !(isLoopback && configured.protocol === "http:")) {
    throw new Error("Embed link origin must use HTTPS (HTTP is allowed only for loopback hosts)");
  }
  return configured.origin;
};

const configuredEmbedUrl = (id: string, secret: string, view?: "iframe"): string => {
  const url = new URL(`/embed/${encodeURIComponent(id)}`, configuredEmbedOrigin());
  url.searchParams.set("token", secret);
  if (view) url.searchParams.set("view", view);
  return url.toString();
};

interface EmbedTargetMetadata {
  scopeNodeId: string;
  targetName: string;
  nodeType: string | null;
}

const resolveEmbedTargetMetadata = async (
  type: EmbedTargetType,
  typeId: string,
  forCreate = false,
): Promise<EmbedTargetMetadata | null> => {
  const db = await getDb();
  const actorId = resolveActorId("local-admin");
  const spaceId = getContextSpaceId();
  let scopeNodeId: string | null = null;
  let targetName = typeId;

  if (type === "node") {
    scopeNodeId = typeId;
  } else if (type === "change-request") {
    const changeRequest = await getChangeRequest(typeId);
    scopeNodeId = changeRequest ? changeRequestEmbedScopeNodeId(changeRequest) : null;
    targetName = changeRequest?.id ?? typeId;
  } else {
    const record = await getRecord(typeId);
    scopeNodeId = record?.base.nodeId ?? null;
    targetName = record?.id ?? typeId;
  }
  if (!scopeNodeId) return null;
  const level = await getEffectiveNodeLevel(scopeNodeId, actorId, db);
  const requiredLevel =
    forCreate && type === "change-request"
      ? "changeRequest"
      : forCreate && type === "record-detail"
        ? "write"
        : "manage";
  if (!level || !hasApiKeyLevel(level, requiredLevel)) return null;

  const [node] = await db
    .select({ name: busabaseNodes.name, type: busabaseNodes.type })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.id, scopeNodeId),
        eq(busabaseNodes.spaceId, spaceId),
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
      ),
    )
    .limit(1);
  if (!node) return null;

  return {
    scopeNodeId,
    targetName: type === "node" ? node.name : targetName,
    nodeType: type === "node" ? node.type : null,
  };
};

/** Targets resolved at once while listing; each costs a few small reads (a CR more). */
const EMBED_TARGET_RESOLVE_CONCURRENCY = 4;
/** Ids per `IN (...)` read, far below Postgres's 65,535 bind-parameter limit. */
const EMBED_TARGET_ID_CHUNK = 5_000;

const embedTargetKey = (type: EmbedTargetType, typeId: string) => `${type}:${typeId}`;

/** `items.map(fn)` with at most `limit` calls in flight; results keep input order. */
const mapWithConcurrency = async <T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> => {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
};

const chunked = <T>(items: readonly T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
};

/**
 * `resolveEmbedTargetMetadata(type, typeId)` (the manage-level, non-create
 * check) for many targets at once, keyed by `embedTargetKey`.
 *
 * Listing a space's links used to call it once per link, one after another:
 * each call hydrated a whole record (or change request) just to read the node
 * it hangs off, then read that node's permission level and row. 710 links took
 * 8–12 s. Here every distinct target is resolved once, records by one read of
 * `(record id → its Base's node)` under the same space + Base-visibility filter
 * `getRecord` applies, nodes by one read, and the per-node permission level and
 * per-change-request visibility (which have their own rules) a few at a time
 * through the same functions the single resolver calls.
 */
const resolveEmbedTargetsForListing = async (
  targets: ReadonlyArray<{ type: EmbedTargetType; typeId: string }>,
): Promise<Map<string, EmbedTargetMetadata | null>> => {
  const db = await getDb();
  const actorId = resolveActorId("local-admin");
  const spaceId = getContextSpaceId();
  const unique = new Map<string, { type: EmbedTargetType; typeId: string }>();
  for (const target of targets) unique.set(embedTargetKey(target.type, target.typeId), target);

  const recordIds = [...unique.values()]
    .filter((target) => target.type === "record-detail")
    .map((target) => target.typeId);
  const recordScopeNodeIds = new Map<string, string | null>();
  for (const ids of chunked(recordIds, EMBED_TARGET_ID_CHUNK)) {
    const rows = await db
      .select({ id: busabaseRecords.id, nodeId: busabaseBases.nodeId })
      .from(busabaseRecords)
      .innerJoin(busabaseBases, eq(busabaseBases.id, busabaseRecords.baseId))
      .where(
        and(
          inArray(busabaseRecords.id, ids),
          eq(busabaseRecords.spaceId, spaceId),
          buildBaseVisibilityExists(db, busabaseRecords.baseId),
        ),
      );
    for (const row of rows) recordScopeNodeIds.set(row.id, row.nodeId);
  }

  const changeRequestIds = [...unique.values()]
    .filter((target) => target.type === "change-request")
    .map((target) => target.typeId);
  const changeRequestScopes = new Map(
    await mapWithConcurrency(changeRequestIds, EMBED_TARGET_RESOLVE_CONCURRENCY, async (id) => {
      const changeRequest = await getChangeRequest(id);
      return [
        id,
        {
          scopeNodeId: changeRequest ? changeRequestEmbedScopeNodeId(changeRequest) : null,
          targetName: changeRequest?.id ?? id,
        },
      ] as const;
    }),
  );

  const scopes = new Map<string, { scopeNodeId: string | null; targetName: string }>();
  for (const [key, target] of unique) {
    if (target.type === "node") {
      scopes.set(key, { scopeNodeId: target.typeId, targetName: target.typeId });
    } else if (target.type === "change-request") {
      scopes.set(
        key,
        changeRequestScopes.get(target.typeId) ?? { scopeNodeId: null, targetName: target.typeId },
      );
    } else {
      const scopeNodeId = recordScopeNodeIds.get(target.typeId) ?? null;
      // `getRecord` answers the record itself, whose id is the one asked for.
      scopes.set(key, { scopeNodeId, targetName: target.typeId });
    }
  }

  const scopeNodeIds = [
    ...new Set(
      [...scopes.values()]
        .map((scope) => scope.scopeNodeId)
        .filter((nodeId): nodeId is string => Boolean(nodeId)),
    ),
  ];
  const levels = new Map(
    await mapWithConcurrency(
      scopeNodeIds,
      EMBED_TARGET_RESOLVE_CONCURRENCY,
      async (nodeId) => [nodeId, await getEffectiveNodeLevel(nodeId, actorId, db)] as const,
    ),
  );
  const manageable = scopeNodeIds.filter((nodeId) => {
    const level = levels.get(nodeId);
    return Boolean(level && hasApiKeyLevel(level, "manage"));
  });
  const nodes = new Map<string, { name: string; type: string }>();
  for (const ids of chunked(manageable, EMBED_TARGET_ID_CHUNK)) {
    const rows = await db
      .select({ id: busabaseNodes.id, name: busabaseNodes.name, type: busabaseNodes.type })
      .from(busabaseNodes)
      .where(
        and(
          inArray(busabaseNodes.id, ids),
          eq(busabaseNodes.spaceId, spaceId),
          isNull(busabaseNodes.archivedAt),
          isNull(busabaseNodes.deletedAt),
        ),
      );
    for (const row of rows) nodes.set(row.id, { name: row.name, type: row.type });
  }

  const resolved = new Map<string, EmbedTargetMetadata | null>();
  for (const [key, target] of unique) {
    const scope = scopes.get(key);
    const node = scope?.scopeNodeId ? nodes.get(scope.scopeNodeId) : undefined;
    resolved.set(
      key,
      scope?.scopeNodeId && node
        ? {
            scopeNodeId: scope.scopeNodeId,
            targetName: target.type === "node" ? node.name : scope.targetName,
            nodeType: target.type === "node" ? node.type : null,
          }
        : null,
    );
  }
  return resolved;
};

function changeRequestEmbedScopeNodeId(
  changeRequest: NonNullable<Awaited<ReturnType<typeof getChangeRequest>>>,
): string | null {
  const canonicalScope = changeRequest.nodeId ?? changeRequest.base?.nodeId;
  if (canonicalScope) return canonicalScope;

  const operation = changeRequest.primaryOperation;
  if (operation?.operation !== "node_create") return null;
  const payload = operation.headCommit.payload as { parentNodeId?: unknown };
  return typeof payload.parentNodeId === "string" && payload.parentNodeId
    ? payload.parentNodeId
    : rootNodeIdForSpace(getContextSpaceId());
}

const toEmbedLinkVO = (row: {
  id: string;
  type: EmbedTargetType;
  typeId: string;
  targetName: string;
  nodeType: string | null;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  frameMode: string;
  allowedOrigins: string[];
}): EmbedLinkVO => ({
  id: row.id,
  type: row.type,
  typeId: row.typeId,
  targetName: row.targetName,
  nodeType: row.nodeType ? EmbedNodeTypeSchema.parse(row.nodeType) : null,
  createdAt: row.createdAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
  revokedAt: row.revokedAt?.toISOString() ?? null,
  active: isEmbedLinkActive(row),
  framePolicy: EmbedFramePolicyVOSchema.parse({
    mode: row.frameMode,
    allowedOrigins: row.allowedOrigins,
  }),
});

export const createEmbedLink = async (input: CreateEmbedLinkDTO): Promise<CreatedEmbedLinkVO> => {
  // A proposal preview may be shared by a changeRequest-scoped credential,
  // but only when it can propose on EVERY node affected by the CR. The shared
  // metadata resolver remains manage-only for audit/list/revoke. Record-detail
  // creation requires write on its Base node; sharing a whole Node needs manage.
  if (input.type === "change-request") {
    await assertChangeRequestPermission(input.typeId, "changeRequest");
  }
  const target = await resolveEmbedTargetMetadata(input.type, input.typeId, true);
  if (!target) throw new ORPCError("NOT_FOUND", { message: "Embed target not found" });
  return mintEmbedLink(input, { targetName: target.targetName, nodeType: target.nodeType });
};

/** A single, short-lived preview for a visible, reviewable CR in the active Space. */
export const createChangeRequestPreviewLink = async (
  changeRequestId: string,
): Promise<CreatedEmbedLinkVO> => {
  const changeRequest = await getChangeRequest(changeRequestId);
  if (
    !changeRequest ||
    !["in_review", "changes_requested", "approved", "conflict"].includes(changeRequest.status)
  ) {
    throw new ORPCError("NOT_FOUND", { message: "Change request preview not available" });
  }
  // Never accept type, expiry or frame policy from the caller. Visibility is checked
  // by getChangeRequest against the active Space and every affected node.
  return mintEmbedLink(
    {
      type: "change-request",
      typeId: changeRequestId,
      expiresInMinutes: 5,
      framePolicy: { mode: "anywhere", allowedOrigins: [] },
    },
    { targetName: changeRequest.id, nodeType: null },
  );
};

/** What a link opens, as the subject of an activity event. */
const embedAuditSubject = ({ type, typeId }: { type: EmbedTargetType; typeId: string }) =>
  type === "node"
    ? { nodeId: typeId }
    : type === "record-detail"
      ? { recordId: typeId }
      : { changeRequestId: typeId };

const mintEmbedLink = async (
  input: CreateEmbedLinkDTO,
  target: Pick<EmbedTargetMetadata, "targetName" | "nodeType">,
): Promise<CreatedEmbedLinkVO> => {
  const db = await getDb();
  const nodeType = target.nodeType ? EmbedNodeTypeSchema.safeParse(target.nodeType) : null;
  if (nodeType && !nodeType.success) {
    throw new ORPCError("BAD_REQUEST", { message: "Unsupported node type" });
  }

  const id = makePublicId();
  const secret = makeSecret();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + input.expiresInMinutes * 60_000);
  const source = getContextSourceProvenance();
  const created = await db.transaction(async (tx) => {
    const [link] = await tx
      .insert(busabaseEmbedLinks)
      .values({
        id,
        spaceId: getContextSpaceId(),
        type: input.type,
        typeId: input.typeId,
        secretHash: hashEmbedSecret(secret),
        createdBy: resolveActorId("local-admin"),
        createdByApiKeyId: source?.apiKey?.id ?? LOCAL_API_KEY_ID,
        frameMode: input.framePolicy.mode,
        allowedOrigins: input.framePolicy.allowedOrigins,
        expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await insertAuditEvent(tx, {
      action: "embed_link.created",
      ...embedAuditSubject(input),
      metadata: { embedLinkId: id, expiresAt: expiresAt.toISOString() },
    });
    return link;
  });

  const vo = toEmbedLinkVO({
    ...created,
    type: input.type,
    typeId: input.typeId,
    targetName: target.targetName,
    nodeType: nodeType?.success ? nodeType.data : null,
  });
  return {
    ...vo,
    url: configuredEmbedUrl(id, secret),
    iframeUrl: configuredEmbedUrl(id, secret, "iframe"),
  };
};

export const listEmbedLinks = async (input: ListEmbedLinksDTO): Promise<EmbedLinkVO[]> => {
  const db = await getDb();
  const filters = [eq(busabaseEmbedLinks.spaceId, getContextSpaceId())];
  if (input.type) filters.push(eq(busabaseEmbedLinks.type, input.type));
  if (input.typeId) filters.push(eq(busabaseEmbedLinks.typeId, input.typeId));

  const rows = await db
    .select({
      id: busabaseEmbedLinks.id,
      type: busabaseEmbedLinks.type,
      typeId: busabaseEmbedLinks.typeId,
      createdAt: busabaseEmbedLinks.createdAt,
      expiresAt: busabaseEmbedLinks.expiresAt,
      revokedAt: busabaseEmbedLinks.revokedAt,
      frameMode: busabaseEmbedLinks.frameMode,
      allowedOrigins: busabaseEmbedLinks.allowedOrigins,
    })
    .from(busabaseEmbedLinks)
    .where(and(...filters))
    .orderBy(desc(busabaseEmbedLinks.createdAt));

  const targets = await resolveEmbedTargetsForListing(rows);
  return rows.flatMap((row) => {
    const target = targets.get(embedTargetKey(row.type, row.typeId));
    return target ? [toEmbedLinkVO({ ...row, ...target })] : [];
  });
};

interface EmbedLinkAuditCursor {
  createdAt: Date;
  id: string;
}

const encodeEmbedLinkAuditCursor = (cursor: EmbedLinkAuditCursor): string =>
  Buffer.from(
    JSON.stringify({ createdAt: cursor.createdAt.toISOString(), id: cursor.id }),
    "utf8",
  ).toString("base64url");

const decodeEmbedLinkAuditCursor = (cursor: string): EmbedLinkAuditCursor => {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (
      typeof value !== "object" ||
      value === null ||
      typeof (value as { createdAt?: unknown }).createdAt !== "string" ||
      typeof (value as { id?: unknown }).id !== "string" ||
      !(value as { id: string }).id
    ) {
      throw new Error("invalid shape");
    }
    const createdAt = new Date((value as { createdAt: string }).createdAt);
    if (Number.isNaN(createdAt.getTime())) throw new Error("invalid timestamp");
    return { createdAt, id: (value as { id: string }).id };
  } catch {
    throw new ORPCError("BAD_REQUEST", {
      message: "Invalid embed-link cursor. Refresh and try again.",
    });
  }
};

type EmbedLinkAuditRow = {
  id: string;
  type: EmbedTargetType;
  typeId: string;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  frameMode: string;
  allowedOrigins: string[];
};

const embedLinkAuditStatusFilter = (
  status: ListEmbedLinksPagedDTO["status"],
  now: Date,
): SQL | undefined => {
  if (status === "active") {
    return and(isNull(busabaseEmbedLinks.revokedAt), gt(busabaseEmbedLinks.expiresAt, now));
  }
  if (status === "expired") {
    return and(isNull(busabaseEmbedLinks.revokedAt), lte(busabaseEmbedLinks.expiresAt, now));
  }
  if (status === "revoked") return isNotNull(busabaseEmbedLinks.revokedAt);
  return undefined;
};

/**
 * Workspace audit listing. Unlike the target-scoped legacy `list`, this path
 * never loads the whole history: it scans at most four pages of SQL candidates
 * (capped at 400) and carries the last scanned key forward when ACL filtering
 * produces a short page.
 */
export const listEmbedLinksPaged = async (
  input: ListEmbedLinksPagedDTO,
): Promise<EmbedLinksPageVO> => {
  const db = await getDb();
  const now = new Date();
  const cursor = input.cursor ? decodeEmbedLinkAuditCursor(input.cursor) : null;
  const candidateLimit = Math.min(
    EMBED_LINK_AUDIT_MAX_CANDIDATES,
    Math.max(input.limit + 1, input.limit * 4),
  );
  const cursorFilter = cursor
    ? or(
        lt(busabaseEmbedLinks.createdAt, cursor.createdAt),
        and(
          eq(busabaseEmbedLinks.createdAt, cursor.createdAt),
          lt(busabaseEmbedLinks.id, cursor.id),
        ),
      )
    : undefined;
  const rows: EmbedLinkAuditRow[] = await db
    .select({
      id: busabaseEmbedLinks.id,
      type: busabaseEmbedLinks.type,
      typeId: busabaseEmbedLinks.typeId,
      createdAt: busabaseEmbedLinks.createdAt,
      expiresAt: busabaseEmbedLinks.expiresAt,
      revokedAt: busabaseEmbedLinks.revokedAt,
      frameMode: busabaseEmbedLinks.frameMode,
      allowedOrigins: busabaseEmbedLinks.allowedOrigins,
    })
    .from(busabaseEmbedLinks)
    .where(
      and(
        eq(busabaseEmbedLinks.spaceId, getContextSpaceId()),
        embedLinkAuditStatusFilter(input.status, now),
        cursorFilter,
      ),
    )
    .orderBy(desc(busabaseEmbedLinks.createdAt), desc(busabaseEmbedLinks.id))
    .limit(candidateLimit + 1);

  const candidates = rows.slice(0, candidateLimit);
  const targets = new Map<string, EmbedTargetMetadata | null>();
  const visible: Array<{ row: EmbedLinkAuditRow; vo: EmbedLinkVO }> = [];
  let lastScanned: EmbedLinkAuditRow | undefined;
  for (const row of candidates) {
    lastScanned = row;
    const targetKey = `${row.type}:${row.typeId}`;
    let target = targets.get(targetKey);
    if (target === undefined && !targets.has(targetKey)) {
      target = await resolveEmbedTargetMetadata(row.type, row.typeId);
      targets.set(targetKey, target);
    }
    if (target) visible.push({ row, vo: toEmbedLinkVO({ ...row, ...target }) });
    if (visible.length > input.limit) break;
  }

  const page = visible.slice(0, input.limit);
  const hasVisibleMore = visible.length > input.limit;
  const scanWindowHasMore = rows.length > candidateLimit;
  const continuationRow = hasVisibleMore ? page.at(-1)?.row : lastScanned;
  const nextCursor =
    continuationRow && (hasVisibleMore || scanWindowHasMore)
      ? encodeEmbedLinkAuditCursor(continuationRow)
      : null;

  return { items: page.map(({ vo }) => vo), nextCursor };
};

export const revokeEmbedLink = async (id: string): Promise<{ revoked: true }> => {
  const db = await getDb();
  const [link] = await db
    .select({ type: busabaseEmbedLinks.type, typeId: busabaseEmbedLinks.typeId })
    .from(busabaseEmbedLinks)
    .where(and(eq(busabaseEmbedLinks.id, id), eq(busabaseEmbedLinks.spaceId, getContextSpaceId())))
    .limit(1);
  if (!link) throw new ORPCError("NOT_FOUND", { message: "Embed link not found" });
  if (!(await resolveEmbedTargetMetadata(link.type, link.typeId))) {
    throw new ORPCError("NOT_FOUND", { message: "Embed target not found" });
  }

  await db.transaction(async (tx) => {
    const revoked = await tx
      .update(busabaseEmbedLinks)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(busabaseEmbedLinks.id, id),
          eq(busabaseEmbedLinks.spaceId, getContextSpaceId()),
          isNull(busabaseEmbedLinks.revokedAt),
        ),
      )
      .returning();
    if (revoked.length === 0) return;
    await insertAuditEvent(tx, {
      action: "embed_link.revoked",
      ...embedAuditSubject(link),
      metadata: { embedLinkId: id },
    });
  });
  return { revoked: true };
};

/**
 * Whether a node the link authorizes can actually be rendered. The link makes
 * its target readable on its own (`getEffectiveNodeLevel` answers `read` for
 * the embed target), so all that is left is "does the content still exist" —
 * a Base node whose Base row is gone has nothing for the detail view to show.
 * Content itself is read by the page's Node Detail components, per request,
 * under the same capability.
 */
const hasRenderableEmbedNode = async (nodeId: string, nodeType: string): Promise<boolean> => {
  if (nodeType !== "base") return true;
  const db = await getDb();
  const [baseRow] = await db
    .select({ id: busabaseBases.id })
    .from(busabaseBases)
    .where(and(eq(busabaseBases.nodeId, nodeId), isNull(busabaseBases.deletedAt)))
    .limit(1);
  return Boolean(baseRow);
};

interface ResolvedEmbedLinkRecord {
  id: string;
  spaceId: string;
  type: EmbedTargetType;
  typeId: string;
  createdBy: string;
  createdByApiKeyId: string;
  expiresAt: Date;
  framePolicy: EmbedFramePolicyVO;
}

/**
 * The row behind a capability whose secret checks out, whatever its lifetime
 * says. Callers decide what an expired or revoked row means to them.
 */
const readEmbedLinkRecord = async (
  id: string,
  secret: string,
): Promise<(ResolvedEmbedLinkRecord & { revokedAt: Date | null }) | null> => {
  if (!EMBED_PUBLIC_ID_PATTERN.test(id) || !EMBED_SECRET_PATTERN.test(secret)) return null;
  const db = await getDb();
  const [row] = await db
    .select({
      id: busabaseEmbedLinks.id,
      spaceId: busabaseEmbedLinks.spaceId,
      type: busabaseEmbedLinks.type,
      typeId: busabaseEmbedLinks.typeId,
      secretHash: busabaseEmbedLinks.secretHash,
      createdBy: busabaseEmbedLinks.createdBy,
      createdByApiKeyId: busabaseEmbedLinks.createdByApiKeyId,
      frameMode: busabaseEmbedLinks.frameMode,
      allowedOrigins: busabaseEmbedLinks.allowedOrigins,
      expiresAt: busabaseEmbedLinks.expiresAt,
      revokedAt: busabaseEmbedLinks.revokedAt,
    })
    .from(busabaseEmbedLinks)
    .where(eq(busabaseEmbedLinks.id, id))
    .limit(1);
  if (!row || !verifyEmbedSecret(secret, row.secretHash)) return null;
  const type = EmbedTargetTypeSchema.safeParse(row.type);
  const framePolicy = EmbedFramePolicyVOSchema.safeParse({
    mode: row.frameMode,
    allowedOrigins: row.allowedOrigins,
  });
  return type.success && framePolicy.success
    ? { ...row, type: type.data, framePolicy: framePolicy.data }
    : null;
};

const resolveEmbedLinkRecord = async (
  id: string,
  secret: string,
  at = new Date(),
): Promise<ResolvedEmbedLinkRecord | null> => {
  const row = await readEmbedLinkRecord(id, secret);
  return row && isEmbedLinkActive(row, at) ? row : null;
};

/**
 * A link that ran out its time, as opposed to one that never worked or was
 * taken back. Expiry is the one failure a visitor is told about by name —
 * "ask for a new link" is something they can act on. Only the holder of the
 * real secret learns it; an unknown id, a wrong secret or a revoked link stay
 * the same anonymous "unavailable".
 */
const isExpiredEmbedLinkRecord = (
  row: { expiresAt: Date; revokedAt: Date | null },
  at: Date,
): boolean => row.revokedAt === null && row.expiresAt.getTime() <= at.getTime();

export const resolveExpiredEmbedLink = async (
  id: string,
  secret: string,
  at = new Date(),
): Promise<{ type: EmbedTargetType; framePolicy: EmbedFramePolicyVO } | null> => {
  const row = await readEmbedLinkRecord(id, secret);
  return row && isExpiredEmbedLinkRecord(row, at)
    ? { type: row.type, framePolicy: row.framePolicy }
    : null;
};

/**
 * `resolveExpiredEmbedLink` for the AirApp page: only a link whose target is
 * still an AirApp node counts, so a doc link opened at `/airapp` stays
 * "unavailable" before and after it expires.
 */
export const resolveExpiredAirAppEmbedLink = async (
  id: string,
  secret: string,
  at = new Date(),
): Promise<{ framePolicy: EmbedFramePolicyVO } | null> => {
  const row = await readEmbedLinkRecord(id, secret);
  if (!row || row.type !== "node" || !isExpiredEmbedLinkRecord(row, at)) return null;
  const db = await getDb();
  const [node] = await db
    .select({ type: busabaseNodes.type })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.id, row.typeId),
        eq(busabaseNodes.spaceId, row.spaceId),
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
      ),
    )
    .limit(1);
  return node?.type === "airapp" ? { framePolicy: row.framePolicy } : null;
};

export type ResolvedEmbedLink = ResolvedPolymorphicEmbedVO;

export interface EmbedRequestContext {
  actorId: string;
  spaceId: string;
  restrictedVisibility: boolean;
  actorTeamIds?: readonly string[];
  embedTargetNodeId?: string;
  embedRecordScope?: BusabaseEmbedRecordScope;
}

/**
 * Resolve a capability to its row PLUS the host's verdict on the credential
 * behind it, or null if either says no.
 *
 * The pairing is the point. A row on its own only proves the secret matches an
 * unexpired, unrevoked link; whether its CREATOR is still a member, still
 * unbanned, and still holds a live API key is `resolveEmbedActorState`'s
 * answer, and every caller needs both. Keeping them apart meant each entry
 * point re-spelled the same two checks, and a future one could quietly ship
 * with only the first.
 */
const resolveActiveEmbedLink = async (id: string, secret: string, at: Date) => {
  const row = await resolveEmbedLinkRecord(id, secret, at);
  if (!row) return null;
  const actorState = await resolveEmbedActorState({
    actorId: row.createdBy,
    spaceId: row.spaceId,
    apiKeyId: row.createdByApiKeyId,
  });
  return actorState.active ? { row, actorState } : null;
};

/**
 * Authority for an already-open content page. Unlike
 * frame-policy metadata, this proves the creator is still authorized and the
 * target is still present, including after the deadline has passed.
 * Ordinary nodes need only their identity. Dedicated previews resolve exactly
 * their existing record/ChangeRequest read; only a status leaves this helper.
 */
export const resolveEmbedStatus = async (
  id: string,
  secret: string,
  at = new Date(),
): Promise<{ state: "active" | "expired"; expiresAt: string } | null> => {
  const row = await readEmbedLinkRecord(id, secret);
  if (!row || row.revokedAt !== null) return null;
  const actor = await resolveEmbedActorState({
    actorId: row.createdBy,
    spaceId: row.spaceId,
    apiKeyId: row.createdByApiKeyId,
  });
  if (!actor.active) return null;
  const db = await getDb();
  let present: boolean;
  try {
    present = await runWithEmbedContext(
      {
        db,
        actorId: row.createdBy,
        spaceId: row.spaceId,
        restrictedVisibility: actor.restrictedVisibility,
        actorTeamIds: actor.actorTeamIds,
        ...(row.type === "node" ? { embedTargetNodeId: row.typeId } : {}),
      },
      async () => {
        if (row.type === "record-detail") return Boolean(await getRecord(row.typeId));
        if (row.type === "change-request") return Boolean(await getChangeRequest(row.typeId));
        const [node] = await db
          .select({ type: busabaseNodes.type })
          .from(busabaseNodes)
          .where(
            and(
              eq(busabaseNodes.id, row.typeId),
              eq(busabaseNodes.spaceId, row.spaceId),
              isNull(busabaseNodes.archivedAt),
              isNull(busabaseNodes.deletedAt),
            ),
          )
          .limit(1);
        return Boolean(
          node &&
            node.type !== "airapp" &&
            EmbedNodeTypeSchema.safeParse(node.type).success &&
            (await hasRenderableEmbedNode(row.typeId, node.type)),
        );
      },
    );
  } catch (error) {
    if (error instanceof ORPCError && (error.code === "NOT_FOUND" || error.code === "FORBIDDEN"))
      return null;
    throw error;
  }
  if (!present) return null;
  return {
    state: isExpiredEmbedLinkRecord(row, at) ? "expired" : "active",
    expiresAt: row.expiresAt.toISOString(),
  };
};

export const resolveEmbedRequestContext = async (
  id: string,
  secret: string,
  at = new Date(),
): Promise<EmbedRequestContext | null> => {
  const active = await resolveActiveEmbedLink(id, secret, at);
  if (!active) return null;
  const context: EmbedRequestContext = {
    actorId: active.row.createdBy,
    spaceId: active.row.spaceId,
    restrictedVisibility: active.actorState.restrictedVisibility,
    actorTeamIds: active.actorState.actorTeamIds,
    ...(active.row.type === "node" ? { embedTargetNodeId: active.row.typeId } : {}),
  };
  if (active.row.type === "record-detail") {
    const db = await getDb();
    const record = await runWithEmbedContext({ ...context, db }, () =>
      getRecord(active.row.typeId),
    );
    if (!record?.base.nodeId) return null;
    context.embedRecordScope = {
      recordId: record.id,
      baseId: record.baseId,
      baseNodeId: record.base.nodeId,
      baseSlug: record.base.slug,
    };
  }
  return context;
};

export const resolveEmbedLink = async (
  id: string,
  secret: string,
  at = new Date(),
): Promise<ResolvedEmbedLink | null> => {
  const active = await resolveActiveEmbedLink(id, secret, at);
  if (!active) return null;
  const { row, actorState } = active;
  const db = await getDb();

  const [targetNode] = await db
    .select({ name: busabaseNodes.name, slug: busabaseNodes.slug, type: busabaseNodes.type })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.id, row.typeId),
        eq(busabaseNodes.spaceId, row.spaceId),
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
      ),
    )
    .limit(1);
  const base = {
    id: row.id,
    spaceId: row.spaceId,
    typeId: row.typeId,
    targetName: row.type === "node" ? (targetNode?.name ?? row.typeId) : row.typeId,
    expiresAt: row.expiresAt.toISOString(),
    framePolicy: row.framePolicy,
  };

  try {
    return await runWithEmbedContext(
      {
        db,
        actorId: row.createdBy,
        spaceId: row.spaceId,
        restrictedVisibility: actorState.restrictedVisibility,
        actorTeamIds: actorState.actorTeamIds,
        ...(row.type === "node" ? { embedTargetNodeId: row.typeId } : {}),
      },
      async () => {
        if (row.type === "change-request") {
          const changeRequest = await getChangeRequest(row.typeId);
          return changeRequest ? { ...base, type: row.type, changeRequest } : null;
        }
        if (row.type === "record-detail") {
          const record = await getRecord(row.typeId);
          return record ? { ...base, type: row.type, record } : null;
        }
        const nodeType = targetNode ? EmbedNodeTypeSchema.safeParse(targetNode.type) : null;
        if (!targetNode || !nodeType?.success) return null;
        if (!(await hasRenderableEmbedNode(row.typeId, nodeType.data))) return null;
        return {
          ...base,
          type: row.type,
          node: {
            id: row.typeId,
            type: nodeType.data,
            slug: targetNode.slug || row.typeId,
            name: targetNode.name,
          },
        };
      },
    );
  } catch (error) {
    if (error instanceof ORPCError && error.code === "NOT_FOUND") return null;
    throw error;
  }
};

export interface AirAppEmbedCapability {
  id: string;
  spaceId: string;
  nodeId: string;
  createdBy: string;
  createdByApiKeyId: string;
  expiresAt: Date;
  framePolicy: EmbedFramePolicyVO;
  isSpaceManager: boolean;
  restrictedVisibility: boolean;
  actorTeamIds?: readonly string[];
}

export const resolveAirAppEmbedCapability = async (
  id: string,
  secret: string,
  expectedNodeId?: string,
  at = new Date(),
): Promise<AirAppEmbedCapability | null> => {
  const row = await resolveEmbedLinkRecord(id, secret, at);
  if (!row || row.type !== "node") return null;
  const db = await getDb();
  const [node] = await db
    .select({ type: busabaseNodes.type })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.id, row.typeId),
        eq(busabaseNodes.spaceId, row.spaceId),
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
      ),
    )
    .limit(1);
  if (node?.type !== "airapp") return null;
  if (expectedNodeId !== undefined && expectedNodeId !== row.typeId) return null;
  const actorState = await resolveEmbedActorState({
    actorId: row.createdBy,
    spaceId: row.spaceId,
    apiKeyId: row.createdByApiKeyId,
  });
  if (!actorState.active) return null;
  return {
    id: row.id,
    spaceId: row.spaceId,
    nodeId: row.typeId,
    createdBy: row.createdBy,
    createdByApiKeyId: row.createdByApiKeyId,
    expiresAt: row.expiresAt,
    framePolicy: row.framePolicy,
    isSpaceManager: actorState.isSpaceManager,
    restrictedVisibility: actorState.restrictedVisibility,
    actorTeamIds: actorState.actorTeamIds,
  };
};

export const resolveAirAppEmbedRuntime = async (
  id: string,
  secret: string,
  at = new Date(),
  /** False for a host page that only needs to know what the link names, not run it. */
  withFiles = true,
): Promise<AirAppEmbedRuntimeVO | null> => {
  const capability = await resolveAirAppEmbedCapability(id, secret, undefined, at);
  if (!capability) return null;
  try {
    return await runWithEmbedContext(
      {
        db: await getDb(),
        actorId: capability.createdBy,
        spaceId: capability.spaceId,
        restrictedVisibility: capability.restrictedVisibility,
        actorTeamIds: capability.actorTeamIds,
        embedTargetNodeId: capability.nodeId,
      },
      async () => {
        const airapp = await getAirApp(capability.nodeId);
        const entries = await Promise.all(
          (withFiles ? airapp.files : []).map(async (file) => {
            const detail = await readAirAppFile(capability.nodeId, file.path);
            return detail.encoding === "utf8" ? ([file.path, detail.content] as const) : null;
          }),
        );
        return {
          id: capability.id,
          nodeId: capability.nodeId,
          nodeName: airapp.node.name,
          expiresAt: capability.expiresAt.toISOString(),
          framePolicy: capability.framePolicy,
          files: Object.fromEntries(entries.filter((entry) => entry !== null)),
        };
      },
    );
  } catch (error) {
    if (error instanceof ORPCError && error.code === "NOT_FOUND") return null;
    throw error;
  }
};

export interface EmbedCapabilityMetadata {
  expiresAt: Date;
  framePolicy: EmbedFramePolicyVO;
  /**
   * The link's time ran out. It still gets its framing policy and cookie so
   * the page it lands on — inside the embedding site's iframe, too — can say
   * "expired" instead of being blocked or showing a bare "unavailable".
   */
  expired: boolean;
}

/** Metadata for a live or expired link; null for anything unknown or revoked. */
export const resolveEmbedCapabilityMetadata = async (
  id: string,
  secret: string,
  at = new Date(),
): Promise<EmbedCapabilityMetadata | null> => {
  const row = await readEmbedLinkRecord(id, secret);
  if (!row) return null;
  const expired = isExpiredEmbedLinkRecord(row, at);
  return isEmbedLinkActive(row, at) || expired
    ? { expiresAt: row.expiresAt, framePolicy: row.framePolicy, expired }
    : null;
};

export const resolveEmbedFramePolicy = async (
  id: string,
  secret: string,
  at = new Date(),
): Promise<EmbedFramePolicyVO | null> =>
  (await resolveEmbedCapabilityMetadata(id, secret, at))?.framePolicy ?? null;
