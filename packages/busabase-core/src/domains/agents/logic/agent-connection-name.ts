import { createHash } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { getContextActorId, getContextSpaceId } from "../../../context";
import { getDb } from "../../../db";
import { decodeVaultValue, encodeVaultValue } from "../../vault/logic/vault-crypto";
import { busabaseVaultItems } from "../../vault/schema/vault-items";
import {
  agentSessionScopeReferences,
  logAgentSessionDiagnostic,
} from "./agent-session-diagnostics";

const NAME_KEY_PREFIX = "AGENT_CONNECTION_NAME:";
// Internal records must not enter the editable user Vault or its replace/clear flow.
const INTERNAL_OWNER_PREFIX = "agent-connection-name:";
export const connectionNameOwner = () => getContextActorId() ?? "local-user";
const identity = (ownerId: string, slug: string) => JSON.stringify([ownerId, slug]);

const unreadableNames = new Map<string, number>();
function logUnreadableName(id: string): void {
  const connectionId = createHash("sha256").update(id).digest("hex").slice(0, 16);
  const now = Date.now();
  const previous = unreadableNames.get(connectionId);
  if (previous !== undefined && now >= previous && now - previous < 60_000) return;
  if (unreadableNames.size >= 256)
    unreadableNames.delete(unreadableNames.keys().next().value as string);
  unreadableNames.set(connectionId, now);
  logAgentSessionDiagnostic(
    "connection_name_unreadable",
    {
      ...agentSessionScopeReferences({
        spaceId: getContextSpaceId(),
        actorId: getContextActorId() ?? null,
      }),
      connectionId,
      stage: "display_name_decode",
      reason: "metadata_unreadable",
      outcome: "fallback_name",
    },
    { level: "warn", force: true },
  );
}

/** Separate metadata survives credential rotation without changing provider identity. */
export async function listConnectionNames(): Promise<Map<string, string>> {
  const database = await getDb();
  const spaceId = getContextSpaceId();
  const rows = await database
    .select()
    .from(busabaseVaultItems)
    .where(
      and(
        eq(busabaseVaultItems.scopeType, "workspace"),
        eq(busabaseVaultItems.scopeId, spaceId),
        like(busabaseVaultItems.key, `${NAME_KEY_PREFIX}%`),
      ),
    );
  const names = new Map<string, string>();
  for (const row of rows) {
    if (
      row.scopeType !== "workspace" ||
      row.scopeId !== spaceId ||
      !row.key.startsWith(NAME_KEY_PREFIX) ||
      !row.userId.startsWith(INTERNAL_OWNER_PREFIX)
    )
      continue;
    let name: string;
    try {
      name = decodeVaultValue(row.valuePayload);
    } catch {
      logUnreadableName(row.id);
      continue;
    }
    names.set(
      identity(
        row.userId.slice(INTERNAL_OWNER_PREFIX.length),
        row.key.slice(NAME_KEY_PREFIX.length),
      ),
      name,
    );
  }
  return names;
}

export function connectionDisplayName(
  names: Map<string, string>,
  ownerId: string,
  slug: string,
  fallback: string,
): string {
  return names.get(identity(ownerId, slug)) ?? fallback;
}

/** What the caller calls their own connection: the name they gave it, or the provider's. */
export async function ownConnectionName(slug: string, fallback: string): Promise<string> {
  return connectionDisplayName(await listConnectionNames(), connectionNameOwner(), slug, fallback);
}

export async function saveConnectionName(slug: string, name: string): Promise<void> {
  const database = await getDb();
  const actorId = connectionNameOwner();
  const spaceId = getContextSpaceId();
  // The stable id makes concurrent first edits an atomic upsert, not duplicate labels.
  const id = `acn_${createHash("sha256")
    .update(JSON.stringify([actorId, spaceId, slug]))
    .digest("hex")}`;
  const valuePayload = encodeVaultValue(name, {
    requireEncryption: getContextActorId() !== undefined,
  });
  await database
    .insert(busabaseVaultItems)
    .values({
      id,
      userId: `${INTERNAL_OWNER_PREFIX}${actorId}`,
      kind: "variable",
      key: `${NAME_KEY_PREFIX}${slug}`,
      valuePayload,
      scopeType: "workspace",
      scopeId: spaceId,
      environment: "production",
      description: "Agent display name",
      access: { runtime: false, reveal: false, edit: false, share: true },
    })
    .onConflictDoUpdate({
      target: busabaseVaultItems.id,
      set: { valuePayload, updatedAt: new Date() },
    });
}
