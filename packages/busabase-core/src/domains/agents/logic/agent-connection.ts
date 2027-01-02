import { noteAuditEvent } from "../../../logic/audit-writer";
import { shownAgentName } from "./agent-connection-detail";
import { closeAgentSessions, listLiveAgentSessionIds } from "./agent-session-manager";
import {
  deleteSessionsBySlug,
  endSessionsBySlug,
  loadSessions,
  normalizeLegacyBudaSessions,
} from "./agent-session-store";
import { disconnectBuda, getOwnedBudaConnectionIdentity } from "./buda-connection";
import {
  computerSlug,
  disconnectAgentComputer,
  isComputerAgentSlug,
  removeComputerAgent,
} from "./computer-agents";
import { beginRouterConnectionDisconnect, disconnectRouterConnection } from "./router-connection";

const isBudaConnection = (slug: string) => slug === "buda" || slug.startsWith("buda:");

export async function disconnectAgentConnection(
  slug: string,
): Promise<{ ok: true; endedSessionCount: number }> {
  if (slug.startsWith("acprouter:")) await beginRouterConnectionDisconnect(slug);
  const identity = isBudaConnection(slug) ? await getOwnedBudaConnectionIdentity(slug) : null;
  if (identity?.legacy) await normalizeLegacyBudaSessions(identity.canonicalSlug);
  const sessionSlug = identity?.canonicalSlug ?? slug;
  const connectedSessions = (await loadSessions()).filter(
    (session) => session.slug === sessionSlug,
  );
  const endedSessionIds = await endSessionsBySlug(sessionSlug);
  await closeAgentSessions(connectedSessions.map((session) => session.id));

  if (isBudaConnection(slug)) {
    const disconnected = await disconnectBuda(slug);
    if (!disconnected) throw new Error("Agent connection not found.");
  }

  const routerDisconnected = slug.startsWith("acprouter:")
    ? await disconnectRouterConnection(slug)
    : false;
  const removed =
    routerDisconnected || (isComputerAgentSlug(slug) && (await removeComputerAgent(slug)));
  if (!removed && !isBudaConnection(slug) && connectedSessions.length === 0) {
    throw new Error("Agent connection not found.");
  }

  return { ok: true, endedSessionCount: endedSessionIds.length };
}

/** Ends the conversations this space has with a computer's agents, then signs it out everywhere. */
export async function disconnectComputer(computerId: string): Promise<void> {
  const prefix = `${computerSlug(computerId)}:`;
  const sessions = (await loadSessions()).filter((session) => session.slug.startsWith(prefix));
  for (const slug of new Set(sessions.map((session) => session.slug)))
    await endSessionsBySlug(slug);
  await closeAgentSessions(sessions.map((session) => session.id));
  await disconnectAgentComputer(computerId);
}

export async function deleteAgentHistory(
  slug: string,
): Promise<{ ok: true; deletedSessionCount: number }> {
  const identity = isBudaConnection(slug) ? await getOwnedBudaConnectionIdentity(slug) : null;
  if (identity?.legacy) await normalizeLegacyBudaSessions(identity.canonicalSlug);
  const sessionSlug = identity?.canonicalSlug ?? slug;
  const sessions = (await loadSessions()).filter((session) => session.slug === sessionSlug);
  const sessionIds = new Set(sessions.map((session) => session.id));
  for (const sessionId of listLiveAgentSessionIds(sessionSlug)) {
    sessionIds.add(sessionId);
  }
  await endSessionsBySlug(sessionSlug);
  const deletedSessionCount = await deleteSessionsBySlug(sessionSlug);
  await closeAgentSessions([...sessionIds]);
  if (deletedSessionCount > 0)
    await noteAuditEvent({
      action: "agent.history_deleted",
      metadata: {
        agentSlug: sessionSlug,
        name: await shownAgentName(sessionSlug, sessions[0]?.agentName ?? sessionSlug),
        count: deletedSessionCount,
      },
    });
  return { ok: true, deletedSessionCount };
}
