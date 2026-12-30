import "server-only";

/**
 * Agents that work for the caller and stopped to ask whether they may go on. When the
 * server restarts meanwhile, the question is lost and the session still says that it
 * waits. The agent does stand still, so it is worth saying, but not for ever.
 */

import { and, desc, eq, gte, isNull } from "drizzle-orm";
import { getContextActorId, getContextSpaceId } from "../../../context";
import { now } from "../../../logic/kernel";
import { busabaseAgentSessions } from "../../agents/schema/agent-sessions";
import { WAITING_DAYS } from "./discussions";
import { DAY_MS, type Db, MAX_PER_KIND, type WaitingEntry, type WaitingText } from "./types";

export const loadAgentQuestions = async (db: Db): Promise<WaitingEntry[]> => {
  const personId = getContextActorId() ?? null;
  const sessions = await db
    .select({
      id: busabaseAgentSessions.id,
      agentName: busabaseAgentSessions.agentName,
      slug: busabaseAgentSessions.slug,
      since: busabaseAgentSessions.lastActivityAt,
    })
    .from(busabaseAgentSessions)
    .where(
      and(
        eq(busabaseAgentSessions.spaceId, getContextSpaceId()),
        // A conversation belongs to one person; without accounts there is only one.
        personId
          ? eq(busabaseAgentSessions.actorId, personId)
          : isNull(busabaseAgentSessions.actorId),
        eq(busabaseAgentSessions.status, "waiting_permission"),
        gte(
          busabaseAgentSessions.lastActivityAt,
          new Date(now().getTime() - WAITING_DAYS * DAY_MS),
        ),
      ),
    )
    .orderBy(desc(busabaseAgentSessions.lastActivityAt))
    .limit(MAX_PER_KIND);
  const describe: WaitingEntry["describe"] = async (_db, ids) => {
    const shown = new Set(ids);
    return new Map(
      sessions
        .filter(({ id }) => shown.has(id))
        .map(({ agentName, id, slug }): [string, WaitingText] => [
          id,
          {
            what: "An agent that works for them stopped and asks whether it may go on.",
            from: null,
            via: agentName,
            text: null,
            place: null,
            dueAt: null,
            href: `/agents/${encodeURIComponent(slug)}`,
            agentMay: "Say which agent it is and give them the link.",
            askFirst: "Nothing: it can only be answered on that page.",
            comment: null,
            task: null,
          },
        ]),
    );
  };
  return sessions.map(({ id, since }) => ({
    kind: "agent_question",
    id,
    personId,
    since,
    urgent: false,
    describe,
  }));
};
