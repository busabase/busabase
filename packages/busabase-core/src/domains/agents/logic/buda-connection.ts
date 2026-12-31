import { randomUUID } from "node:crypto";
import {
  type AgentConnectionDetailVO,
  type AgentConnectionIssueVO,
  AgentConnectionIssueVOSchema,
} from "busabase-contract/domains/agents/types";
import { and, eq } from "drizzle-orm";
import { generateNanoID } from "openlib/nanoid";
import { getContextActorId, getContextSpaceId, resolveUserRefs } from "../../../context";
import { getDb } from "../../../db";
import { insertAuditEvent } from "../../../logic/audit-writer";
import { decodeVaultValue, encodeVaultValue } from "../../vault/logic/vault-crypto";
import { busabaseVaultItems } from "../../vault/schema/vault-items";
import {
  connectionDisplayName,
  listConnectionNames,
  ownConnectionName,
} from "./agent-connection-name";
import {
  budaConnectionError,
  budaConnectionIssue,
  getBudaConnectionIssue,
  logBudaRejectionOutcome,
} from "./buda-connection-issue";

const LEGACY_CONNECTION_KEY = "BUDA_ACP_CONNECTION";
const CONNECTION_KEY_PREFIX = `${LEGACY_CONNECTION_KEY}:`;
const DEFAULT_BUDA_ORIGIN = "https://buda.im";
const CLIENT_ID = "busabase-cloud";

export function getBudaOAuthOrigin(): string {
  return new URL(process.env.BUDA_OAUTH_ORIGIN?.trim() || DEFAULT_BUDA_ORIGIN).origin;
}

export interface StoredBudaOAuthConnection {
  /** New explicit connections rotate this; automatic refresh preserves it. */
  connectionRevision?: string;
  connectionIssue?: AgentConnectionIssueVO;
  /** Absent in previously saved OAuth connections. */
  kind?: "oauth";
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  agentId: string;
  agentName: string;
}

export interface StoredBudaApiConnection {
  connectionRevision?: string;
  connectionIssue?: AgentConnectionIssueVO;
  kind: "api-token";
  endpoint: string;
  accessToken: string;
  agentId: string;
  agentName: string;
}

export type StoredBudaConnection = StoredBudaOAuthConnection | StoredBudaApiConnection;

export interface BudaConnection {
  /** Internal only: stable across access-token refresh, changed by reconnect. */
  bindingRef: string;
  slug: string;
  agentId: string;
  agentName: string;
  accessToken: string;
  endpoint?: string;
}

export interface BudaConnectionSummary {
  slug: string;
  agentId: string;
  agentName: string;
  ownedByCurrentUser: boolean;
  /** The credential still uses the pre-multi-agent vault key. */
  legacy: boolean;
  connectionIssue?: AgentConnectionIssueVO;
}

export type BudaConnectionScope = "mine" | "space";

const ownerId = () => getContextActorId() ?? "local-user";

const connectionKey = (agentId: string) => `${CONNECTION_KEY_PREFIX}${agentId}`;

export const getBudaSessionSlug = (agentId: string) => `buda:${encodeURIComponent(agentId)}`;

const getAgentIdFromBudaSessionSlug = (slug: string): string | null => {
  if (!slug.startsWith("buda:")) return null;
  try {
    return decodeURIComponent(slug.slice("buda:".length));
  } catch {
    return null;
  }
};

async function readRows(scope: BudaConnectionScope) {
  const database = await getDb();
  const actorId = ownerId();
  const spaceId = getContextSpaceId();
  const rows = await database
    .select()
    .from(busabaseVaultItems)
    .where(
      and(
        eq(busabaseVaultItems.scopeType, "workspace"),
        eq(busabaseVaultItems.scopeId, spaceId),
        ...(scope === "mine" ? [eq(busabaseVaultItems.userId, actorId)] : []),
      ),
    );
  return rows.filter(
    (row) =>
      row.scopeType === "workspace" &&
      row.scopeId === spaceId &&
      (scope === "space" || row.userId === actorId) &&
      (row.key === LEGACY_CONNECTION_KEY || row.key.startsWith(CONNECTION_KEY_PREFIX)),
  );
}

type ConnectionRow = typeof busabaseVaultItems.$inferSelect;

function readStored(row: ConnectionRow): StoredBudaConnection {
  let value: string;
  try {
    value = decodeVaultValue(row.valuePayload);
  } catch {
    throw budaConnectionError(budaConnectionIssue("credential_unreadable", "vault_decode", row.id));
  }
  try {
    return parseStored(value);
  } catch {
    throw budaConnectionError(
      budaConnectionIssue("credential_invalid", "payload_validation", row.id),
    );
  }
}

function tryReadStored(row: ConnectionRow): StoredBudaConnection | undefined {
  try {
    return readStored(row);
  } catch (error) {
    if (!getBudaConnectionIssue(error)) throw error;
    return undefined;
  }
}

function findRow(rows: ConnectionRow[], slug: string) {
  if (slug === "buda")
    return (
      rows.find((row) => row.key === LEGACY_CONNECTION_KEY) ??
      (rows.length === 1 ? rows[0] : undefined)
    );
  const agentId = getAgentIdFromBudaSessionSlug(slug);
  if (!agentId) return undefined;
  // Modern identities are in the key; unrelated credentials must not be decoded.
  const exact = rows.find((row) => row.key === connectionKey(agentId));
  if (exact) return exact;
  return rows.find(
    (row) => row.key === LEGACY_CONNECTION_KEY && tryReadStored(row)?.agentId === agentId,
  );
}

async function readUsableRow(slug: string) {
  const actorId = ownerId();
  const rows = (await readRows("space")).sort(
    (a, b) => Number(b.userId === actorId) - Number(a.userId === actorId),
  );
  return findRow(rows, slug);
}

async function readOwnedRow(slug: string) {
  return findRow(await readRows("mine"), slug);
}

function parseStored(value: string): StoredBudaConnection {
  const parsed = JSON.parse(value) as Record<string, unknown>;
  if (
    !parsed ||
    (parsed.connectionIssue !== undefined &&
      !AgentConnectionIssueVOSchema.safeParse(parsed.connectionIssue).success) ||
    typeof parsed.accessToken !== "string" ||
    typeof parsed.agentId !== "string" ||
    typeof parsed.agentName !== "string" ||
    (parsed.connectionRevision !== undefined &&
      (typeof parsed.connectionRevision !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          parsed.connectionRevision,
        ))) ||
    (parsed.kind === "api-token"
      ? typeof parsed.endpoint !== "string"
      : (parsed.kind !== undefined && parsed.kind !== "oauth") ||
        typeof parsed.refreshToken !== "string" ||
        typeof parsed.expiresAt !== "string")
  ) {
    throw new Error("Saved Buda connection is invalid. Reconnect Buda to continue.");
  }
  if (parsed.connectionIssue !== undefined)
    parsed.connectionIssue = AgentConnectionIssueVOSchema.parse(parsed.connectionIssue);
  return parsed as unknown as StoredBudaConnection;
}

export async function saveBudaConnection(connection: StoredBudaConnection): Promise<string> {
  const database = await getDb();
  const rows = await readRows("mine");
  const existing = rows.find((row) => row.key === connectionKey(connection.agentId));
  const legacy = rows.find((row) => row.key === LEGACY_CONNECTION_KEY);
  const legacyConnection = legacy ? tryReadStored(legacy) : null;
  const target =
    existing ?? (legacyConnection?.agentId === connection.agentId ? legacy : undefined);
  const valuePayload = encodeVaultValue(
    JSON.stringify({ ...connection, connectionIssue: undefined, connectionRevision: randomUUID() }),
    {
      requireEncryption: connection.kind === "api-token" || getContextActorId() !== undefined,
    },
  );
  const slug = getBudaSessionSlug(connection.agentId);
  // A name given earlier outlives the connection, so connecting again shows it too.
  const name = await ownConnectionName(slug, connection.agentName);
  await database.transaction(async (tx) => {
    if (target) {
      await tx
        .update(busabaseVaultItems)
        .set({
          valuePayload,
          description: `Buda ACP: ${connection.agentName}`,
          access: { ...target.access, share: true },
          updatedAt: new Date(),
        })
        .where(eq(busabaseVaultItems.id, target.id));
    } else {
      await tx.insert(busabaseVaultItems).values({
        id: generateNanoID("vlt_", 21),
        userId: ownerId(),
        kind: "secret",
        key: connectionKey(connection.agentId),
        valuePayload,
        scopeType: "workspace",
        scopeId: getContextSpaceId(),
        environment: "production",
        description: `Buda ACP: ${connection.agentName}`,
        access: { runtime: false, reveal: false, edit: false, share: true },
      });
    }
    await insertAuditEvent(tx, {
      action: "agent.connected",
      metadata: { agentSlug: slug, name, again: Boolean(target) },
    });
  });
  return slug;
}

async function refresh(
  rowId: string,
  connection: StoredBudaOAuthConnection,
  expectedPayload: (typeof busabaseVaultItems.$inferSelect)["valuePayload"],
): Promise<StoredBudaOAuthConnection> {
  const budaOrigin = getBudaOAuthOrigin();
  let response: Response;
  try {
    response = await fetch(new URL("/api/oauth/token", budaOrigin), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: connection.refreshToken,
        client_id: CLIENT_ID,
        resource: new URL("/api/acp", budaOrigin).toString(),
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw budaConnectionError(budaConnectionIssue("upstream_unavailable", "oauth_refresh", rowId));
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const rejected =
      response.status === 401 || (response.status === 400 && body?.error === "invalid_grant");
    const issue = budaConnectionIssue(
      rejected
        ? "credential_rejected"
        : response.status === 403
          ? "access_denied"
          : "upstream_unavailable",
      "oauth_refresh",
      rowId,
    );
    if (rejected)
      await markBudaConnectionRejected(
        connection.connectionRevision ? `${rowId}:${connection.connectionRevision}` : rowId,
        issue,
        connection.accessToken,
      );
    throw budaConnectionError(issue);
  }
  let body: {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    agent_id?: string;
    agent_name?: string;
  };
  try {
    body = await response.json();
  } catch {
    throw budaConnectionError(budaConnectionIssue("invalid_response", "oauth_refresh", rowId));
  }
  if (
    !body ||
    typeof body.access_token !== "string" ||
    !body.access_token ||
    typeof body.refresh_token !== "string" ||
    !body.refresh_token ||
    typeof body.expires_in !== "number" ||
    !Number.isFinite(body.expires_in) ||
    body.expires_in <= 0 ||
    !Number.isFinite(new Date(Date.now() + body.expires_in * 1000).getTime())
  ) {
    throw budaConnectionError(budaConnectionIssue("invalid_response", "oauth_refresh", rowId));
  }
  const next = {
    ...connection,
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: new Date(Date.now() + body.expires_in * 1000).toISOString(),
    agentId: body.agent_id || connection.agentId,
    agentName: body.agent_name || connection.agentName,
  };
  const database = await getDb();
  const updated = await database
    .update(busabaseVaultItems)
    .set({
      valuePayload: encodeVaultValue(JSON.stringify(next), {
        requireEncryption: getContextActorId() !== undefined,
      }),
      description: `Buda ACP: ${next.agentName}`,
      updatedAt: new Date(),
    })
    .where(
      and(eq(busabaseVaultItems.id, rowId), eq(busabaseVaultItems.valuePayload, expectedPayload)),
    )
    .returning();
  if (updated.length !== 1)
    throw budaConnectionError(budaConnectionIssue("connection_changed", "oauth_refresh", rowId));
  return next;
}

export async function listBudaConnections(
  scope: BudaConnectionScope = "mine",
): Promise<BudaConnectionSummary[]> {
  const actorId = ownerId();
  const rows = await readRows(scope);
  const names = await listConnectionNames();
  const byAgentId = new Map<string, BudaConnectionSummary>();
  for (const row of rows) {
    let connection: StoredBudaConnection;
    let connectionIssue: AgentConnectionIssueVO | undefined;
    try {
      connection = readStored(row);
      connectionIssue = connection.connectionIssue;
    } catch (error) {
      connectionIssue = getBudaConnectionIssue(error);
      if (!connectionIssue) throw error;
      const agentId = row.key.startsWith(CONNECTION_KEY_PREFIX)
        ? row.key.slice(CONNECTION_KEY_PREFIX.length)
        : "";
      connection = { kind: "api-token", endpoint: "", accessToken: "", agentId, agentName: "Buda" };
    }
    const summary = {
      slug: connection.agentId ? getBudaSessionSlug(connection.agentId) : "buda",
      agentId: connection.agentId,
      agentName: connectionDisplayName(
        names,
        row.userId,
        getBudaSessionSlug(connection.agentId),
        connection.agentName,
      ),
      ownedByCurrentUser: row.userId === actorId,
      legacy: row.key === LEGACY_CONNECTION_KEY,
      ...(connectionIssue ? { connectionIssue } : {}),
    };
    const current = byAgentId.get(connection.agentId);
    if (
      !current ||
      (summary.ownedByCurrentUser && !current.ownedByCurrentUser) ||
      (summary.ownedByCurrentUser === current.ownedByCurrentUser && summary.legacy)
    ) {
      byAgentId.set(connection.agentId, summary);
    }
  }
  return [...byAgentId.values()];
}

/** Reading details never refreshes credentials or opens a provider connection. */
export async function getBudaConnectionDetail(
  slug: string,
): Promise<AgentConnectionDetailVO | null> {
  const row = await readUsableRow(slug);
  if (!row) return null;
  const connection = readStored(row);
  const canonicalSlug = getBudaSessionSlug(connection.agentId);
  // The selected row's own `userId` is the connector — never the viewer. The
  // same row also decides `ownedByCurrentUser`, so attribution and ownership
  // can never disagree about who holds this credential.
  const connectedBy = (await resolveUserRefs([row.userId])).get(row.userId) ?? null;
  return {
    slug: canonicalSlug,
    agentName: connectionDisplayName(
      await listConnectionNames(),
      row.userId,
      canonicalSlug,
      connection.agentName,
    ),
    provider: "buda",
    providerAgentName: connection.agentName,
    agentId: connection.agentId,
    transport: "remote-websocket",
    status: connection.connectionIssue ? "revoked" : "saved",
    ...(connection.connectionIssue ? { connectionIssue: connection.connectionIssue } : {}),
    ownedByCurrentUser: row.userId === ownerId(),
    connectedBy,
  };
}

export async function getBudaConnection(slug = "buda"): Promise<BudaConnection | null> {
  const row = await readUsableRow(slug);
  if (!row) return null;
  let connection = readStored(row);
  if (connection.connectionIssue) throw budaConnectionError(connection.connectionIssue);
  if (
    connection.kind !== "api-token" &&
    new Date(connection.expiresAt).getTime() <= Date.now() + 60_000
  ) {
    connection = await refresh(row.id, connection, row.valuePayload);
  }
  return {
    bindingRef: connection.connectionRevision
      ? `${row.id}:${connection.connectionRevision}`
      : row.id,
    slug: getBudaSessionSlug(connection.agentId),
    accessToken: connection.accessToken,
    agentId: connection.agentId,
    agentName: connection.agentName,
    ...(connection.kind === "api-token" ? { endpoint: connection.endpoint } : {}),
  };
}

/** A late failed socket cannot invalidate a credential replaced by reconnect. */
export async function markBudaConnectionRejected(
  bindingRef: string,
  issue: AgentConnectionIssueVO,
  expectedAccessToken: string,
): Promise<void> {
  if (issue.reason !== "credential_rejected") return;
  const rows = await readRows("space");
  for (const row of rows) {
    if (bindingRef !== row.id && !bindingRef.startsWith(`${row.id}:`)) continue;
    const connection = tryReadStored(row);
    if (!connection) continue;
    const currentRef = connection.connectionRevision
      ? `${row.id}:${connection.connectionRevision}`
      : row.id;
    if (
      currentRef !== bindingRef ||
      connection.accessToken !== expectedAccessToken ||
      connection.connectionIssue
    )
      continue;
    const database = await getDb();
    const updated = await database
      .update(busabaseVaultItems)
      .set({
        valuePayload: encodeVaultValue(JSON.stringify({ ...connection, connectionIssue: issue }), {
          requireEncryption: connection.kind === "api-token" || getContextActorId() !== undefined,
        }),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(busabaseVaultItems.id, row.id),
          eq(busabaseVaultItems.valuePayload, row.valuePayload),
        ),
      )
      .returning();
    logBudaRejectionOutcome(issue, updated.length === 1 ? "recorded" : "stale");
    return;
  }
  logBudaRejectionOutcome(issue, "stale");
}

/** Resolve only the caller-owned credential, including its legacy storage identity. */
export async function getOwnedBudaConnectionIdentity(
  slug: string,
): Promise<{ canonicalSlug: string; legacy: boolean } | null> {
  const row = await readOwnedRow(slug);
  if (!row) return null;
  const connection = readStored(row);
  return {
    canonicalSlug: getBudaSessionSlug(connection.agentId),
    legacy: row.key === LEGACY_CONNECTION_KEY,
  };
}

export async function disconnectBuda(slug = "buda"): Promise<boolean> {
  const database = await getDb();
  const row = await readOwnedRow(slug);
  if (!row) return false;

  const connection = readStored(row);
  const name = await ownConnectionName(
    getBudaSessionSlug(connection.agentId),
    connection.agentName,
  );
  if (connection.kind !== "api-token") {
    const response = await fetch(new URL("/api/oauth/revoke", getBudaOAuthOrigin()), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token: connection.refreshToken,
        token_type_hint: "refresh_token",
        client_id: CLIENT_ID,
      }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      throw new Error("Buda could not revoke this connection. Try again.");
    }
  }

  await database.transaction(async (tx) => {
    await tx.delete(busabaseVaultItems).where(eq(busabaseVaultItems.id, row.id));
    await insertAuditEvent(tx, {
      action: "agent.disconnected",
      metadata: { agentSlug: slug, name },
    });
  });
  return true;
}

export function getBudaAcpUrl(agentId: string): string {
  const configuredUrl = process.env.BUDA_ACP_URL?.trim();
  const url = configuredUrl ? new URL(configuredUrl) : new URL("/api/acp", getBudaOAuthOrigin());
  if (!configuredUrl) url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("agentId", agentId);
  return url.toString();
}
