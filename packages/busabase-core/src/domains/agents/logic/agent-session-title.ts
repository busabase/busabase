import { ORPCError } from "@orpc/server";
import type { AgentSessionVO } from "busabase-contract/domains/agents/types";
import { and, eq, isNull, ne, or, type SQL } from "drizzle-orm";
import { getContextActorId, getContextSpaceId } from "../../../context";
import { getDb } from "../../../db";
import { isRestoreAutomationBlocked } from "../../dump/logic/restore-activity";
import { type AgentSessionPO, busabaseAgentSessions } from "../schema/agent-sessions";
import {
  agentSessionTitleFromAgent,
  agentSessionTitleFromPerson,
  agentSessionTitleFromPrompt,
} from "../utils/agent-session-title";
import {
  agentSessionScopeReferences,
  logAgentSessionDiagnostic,
} from "./agent-session-diagnostics";
import { publishAgentSessionObservationHint } from "./agent-session-observation-signals";
import { type AgentSessionScope, loadScopedSession } from "./agent-session-store";

/**
 * What a conversation is called, and who may change it.
 *
 * Its first message names it, the agent's own title replaces that one, and a
 * person's name is final. The order is part of each UPDATE's WHERE clause, not
 * a read before it: a rename can land in one worker while another is still
 * writing the agent's title.
 *
 * The row is the only copy. A live session keeps none, because a rename from
 * another tab or worker would leave it stale. Naming never touches
 * `lastActivityAt`, so a renamed conversation keeps its place in the list, and
 * needs no turn lease: it says nothing about the turn.
 */
type TitleSource = NonNullable<AgentSessionPO["titleSource"]>;

const currentScope = (): AgentSessionScope => ({
  spaceId: getContextSpaceId(),
  actorId: getContextActorId() ?? null,
});

const ownSession = (sessionId: string, scope: AgentSessionScope) =>
  and(
    eq(busabaseAgentSessions.id, sessionId),
    eq(busabaseAgentSessions.spaceId, scope.spaceId),
    scope.actorId
      ? eq(busabaseAgentSessions.actorId, scope.actorId)
      : isNull(busabaseAgentSessions.actorId),
  );

const mayReplace = (source: TitleSource, title: string): SQL | undefined => {
  const { titleSource } = busabaseAgentSessions;
  if (source === "user") return undefined;
  if (source === "prompt") return isNull(titleSource);
  return or(
    isNull(titleSource),
    eq(titleSource, "prompt"),
    // Agents repeat their title every turn; the same one again is not a change.
    and(eq(titleSource, "agent"), ne(busabaseAgentSessions.title, title)),
  );
};

/** Whether the title was written: `false` when a stronger one stands, or there is no such row. */
async function writeTitle(
  sessionId: string,
  title: string,
  source: TitleSource,
  scope: AgentSessionScope,
): Promise<boolean> {
  const database = await getDb();
  const updated = await database
    .update(busabaseAgentSessions)
    .set({ title, titleSource: source })
    .where(and(ownSession(sessionId, scope), mayReplace(source, title)))
    .returning();
  if (updated.length !== 1) return false;
  publishAgentSessionObservationHint(database, scope, sessionId);
  return true;
}

/** Automatic names are a convenience: failing to write one never fails the turn. */
async function writeAutomaticTitle(
  sessionId: string,
  title: string | null,
  source: "prompt" | "agent",
  scope: AgentSessionScope,
): Promise<void> {
  if (!title) return;
  try {
    if (await isRestoreAutomationBlocked(scope.spaceId)) return;
    await writeTitle(sessionId, title, source, scope);
  } catch (error) {
    logAgentSessionDiagnostic(
      "store_operation_failed",
      {
        stage: "session_title",
        outcome: "storage_failure",
        sessionId,
        ...agentSessionScopeReferences(scope),
      },
      { level: "warn", error },
    );
  }
}

/** Name a conversation nothing has named yet after the message just accepted. */
export const nameSessionFromPrompt = (
  sessionId: string,
  text: string,
  scope: AgentSessionScope,
): Promise<void> =>
  writeAutomaticTitle(sessionId, agentSessionTitleFromPrompt(text), "prompt", scope);

/** Take the title from an ACP `session_info_update`, unless a person chose one. */
export const nameSessionFromAgent = (
  sessionId: string,
  title: unknown,
  scope: AgentSessionScope,
): Promise<void> =>
  writeAutomaticTitle(sessionId, agentSessionTitleFromAgent(title), "agent", scope);

/** The stored title. `null` when there is none, or when it could not be read. */
export async function loadSessionTitle(
  sessionId: string,
  scope: AgentSessionScope = currentScope(),
): Promise<string | null> {
  try {
    const database = await getDb();
    const [row] = await database
      .select({ title: busabaseAgentSessions.title })
      .from(busabaseAgentSessions)
      .where(ownSession(sessionId, scope))
      .limit(1);
    return row?.title ?? null;
  } catch (error) {
    logAgentSessionDiagnostic(
      "store_operation_failed",
      {
        stage: "session_title_read",
        outcome: "storage_failure",
        sessionId,
        ...agentSessionScopeReferences(scope),
      },
      { level: "warn", error },
    );
    return null;
  }
}

/** A person's own name for one of their conversations, running or ended. */
export async function renameAgentSession(
  sessionId: string,
  title: string,
): Promise<AgentSessionVO> {
  const scope = currentScope();
  const named = agentSessionTitleFromPerson(title);
  if (!named) throw new Error("Enter a name for this conversation.");
  if (await isRestoreAutomationBlocked(scope.spaceId))
    throw new ORPCError("CONFLICT", {
      message:
        "This workspace is being restored. Try renaming the conversation again after it finishes.",
    });
  // A foreign conversation looks exactly like an unknown one.
  const session = (await writeTitle(sessionId, named, "user", scope))
    ? await loadScopedSession(sessionId)
    : null;
  if (!session) throw new Error(`Unknown agent session: ${sessionId}`);
  return session;
}
