import type { ChatSessionItem, ChatSessionStatus } from "@acp-ui/web/chat";
import type { AgentSessionVO } from "busabase-contract/domains/agents/types";

const STATUS: Record<AgentSessionVO["status"], ChatSessionStatus> = {
  connecting: "running",
  busy: "running",
  waiting_permission: "waiting",
  failed: "failed",
  idle: "idle",
  ended: "ended",
};

/** Long enough to open a session, think, and still be typing its first message. */
const NEW_FOR_MS = 60 * 60 * 1000;

/**
 * A session's row in the shared session list.
 *
 * A session is named by its first message, so one without a name is either new
 * or older than names themselves; the second kind is known by when it started.
 */
export function agentSessionItem(
  session: Pick<AgentSessionVO, "id" | "title" | "status" | "createdAt" | "lastActivityAt">,
  names: { fresh: string; untitled: (createdAt: string) => string },
  now = Date.now(),
): ChatSessionItem {
  const isNew = now - new Date(session.createdAt).getTime() < NEW_FOR_MS;
  return {
    id: session.id,
    title: session.title ?? (isNew ? names.fresh : names.untitled(session.createdAt)),
    status: STATUS[session.status],
    updatedAt: session.lastActivityAt,
  };
}
