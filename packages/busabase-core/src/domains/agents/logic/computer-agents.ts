import "server-only";

import type { Stream } from "@agentclientprotocol/sdk";
import { ORPCError } from "@orpc/server";
import type {
  AgentComputersVO,
  AgentConnectionDetailVO,
  AgentConnectionVO,
  AgentReplyIssue,
} from "busabase-contract/domains/agents/types";
import { getContextActorId, getContextComputerAgents, resolveUserRefs } from "../../../context";
import { noteAuditEvent } from "../../../logic/audit-writer";
import { ownConnectionName } from "./agent-connection-name";

/**
 * Agents that run on the caller's own computers, reached through a background
 * service those computers run (`busabase-cli daemon`).
 *
 * This package knows only the shape below: accepting computers, starting agents
 * on them and issuing what an agent may read with is the host's
 * (`BusabaseContext.computerAgents`). It is not the ACP Router connection next
 * door, which goes through somebody else's account, and not a
 * `local-subprocess`, which is this very machine.
 */

const COMPUTER_PREFIX = "computer:";

/** `computer:<computerId>:<agentSlug>` */
export const computerAgentSlug = (computerId: string, agentSlug: string): string =>
  `${COMPUTER_PREFIX}${computerId}:${agentSlug}`;

/** One computer's own address, the start of all its agents'. */
export const computerSlug = (computerId: string): string => `${COMPUTER_PREFIX}${computerId}`;

export const isComputerAgentSlug = (slug: string): boolean => slug.startsWith(COMPUTER_PREFIX);

export const parseComputerAgentSlug = (
  slug: string,
): { computerId: string; agentSlug: string } | null => {
  const match = /^computer:([A-Za-z0-9_-]{1,64}):([A-Za-z0-9._-]{1,100})$/.exec(slug);
  return match?.[1] && match[2] ? { computerId: match[1], agentSlug: match[2] } : null;
};

/** How one conversation reaches its agent, in place of an address and a header. */
export interface HostedAgentConnection {
  /** The Busabase connection the agent is given, by the name it calls that connection's tools with. */
  connectionName: string;
  /** Opens a new connection to the agent's computer, from this process. */
  openStream(): Stream;
  /**
   * The `_meta` this conversation is started or reopened with: what the agent
   * may use in this space. Never logged, never stored with the conversation.
   */
  sessionMeta(sessionId: string): Promise<Record<string, unknown>>;
  /** Remembers, before it starts, that this conversation may only read. */
  limitToReading(sessionId: string): Promise<void>;
  /**
   * What the computer answered a request with: the agent is still replying, or it ended the
   * reply for this reason. Null when the error is not such an answer, so nothing is known.
   */
  readFailure(error: unknown): "busy" | Exclude<AgentReplyIssue, "interrupted"> | null;
}

export interface HostedAgentLaunch extends HostedAgentConnection {
  name: string;
  /** Stable identity of person, computer and agent, for the session binding. */
  bindingRef: string;
}

/** The host side of `agents.computers` and of `computer:` agents. Always the caller's own. */
export interface ComputerAgentsHost {
  list(): Promise<AgentComputersVO>;
  addAgent(computerId: string, agentSlug: string): Promise<{ name: string }>;
  /** False when it was not there. */
  removeAgent(computerId: string, agentSlug: string): Promise<boolean>;
  rename(computerId: string, name: string): Promise<void>;
  disconnect(computerId: string): Promise<void>;
  resolve(computerId: string, agentSlug: string): Promise<HostedAgentLaunch>;
  isLimitedToReading(sessionId: string): Promise<boolean>;
}

const requireHost = (): ComputerAgentsHost => {
  const host = getContextComputerAgents();
  if (!host)
    throw new ORPCError("BAD_REQUEST", {
      message: "Computers cannot be connected to this Busabase.",
    });
  return host;
};

export const listAgentComputers = async (): Promise<AgentComputersVO> =>
  (await getContextComputerAgents()?.list()) ?? {
    enabled: false,
    connectCommand: null,
    computers: [],
  };

export async function addComputerAgent(
  computerId: string,
  agentSlug: string,
): Promise<{ slug: string }> {
  const slug = computerAgentSlug(computerId, agentSlug);
  const added = await requireHost().addAgent(computerId, agentSlug);
  await noteAuditEvent({
    action: "agent.connected",
    // Managers of the space read this too, and somebody's computer is no business of theirs.
    metadata: { agentSlug: slug, name: added.name },
  });
  return { slug };
}

export const renameAgentComputer = (computerId: string, name: string): Promise<void> =>
  requireHost().rename(computerId, name);

/** The caller has ended the conversations by now; this signs the computer out. */
export async function disconnectAgentComputer(computerId: string): Promise<void> {
  await requireHost().disconnect(computerId);
  await noteAuditEvent({
    action: "agent.disconnected",
    metadata: { agentSlug: computerSlug(computerId) },
  });
}

/** Stops showing one agent; its computer and the other agents on it stay. */
export async function removeComputerAgent(slug: string): Promise<boolean> {
  const parsed = parseComputerAgentSlug(slug);
  if (!parsed) return false;
  const host = getContextComputerAgents();
  if (!host || !(await host.removeAgent(parsed.computerId, parsed.agentSlug))) return false;
  await noteAuditEvent({
    action: "agent.disconnected",
    metadata: { agentSlug: slug, name: parsed.agentSlug },
  });
  return true;
}

export async function resolveComputerAgentLaunch(slug: string): Promise<HostedAgentLaunch> {
  const parsed = parseComputerAgentSlug(slug);
  if (!parsed) throw new Error(`Unknown agent "${slug}".`);
  return requireHost().resolve(parsed.computerId, parsed.agentSlug);
}

/** `changeRequest` unless the conversation was started to read only. */
export async function computerSessionAccess(sessionId: string): Promise<"read" | "changeRequest"> {
  return (await getContextComputerAgents()?.isLimitedToReading(sessionId))
    ? "read"
    : "changeRequest";
}

export type ComputerAgentConnection = Pick<
  AgentConnectionVO,
  "slug" | "agentName" | "providerAgentSlug" | "computer"
> & { computer: NonNullable<AgentConnectionVO["computer"]> };

/** The agents the caller uses from their computers, under the agents' own names. */
export async function listComputerAgentConnections(): Promise<ComputerAgentConnection[]> {
  const { computers } = await listAgentComputers();
  return computers.flatMap((computer) =>
    computer.agents
      .filter((agent) => agent.added)
      .map((agent) => ({
        slug: agent.slug,
        agentName: agent.name,
        providerAgentSlug: agent.agentSlug,
        computer: { id: computer.id, name: computer.name, online: computer.online },
      })),
  );
}

export async function getComputerAgentDetail(
  slug: string,
): Promise<AgentConnectionDetailVO | null> {
  const parsed = parseComputerAgentSlug(slug);
  if (!parsed) return null;
  const { computers } = await listAgentComputers();
  const computer = computers.find((item) => item.id === parsed.computerId);
  const agent = computer?.agents.find((item) => item.slug === slug && item.added);
  if (!computer || !agent) return null;
  const actorId = getContextActorId();
  return {
    slug,
    agentName: await ownConnectionName(slug, agent.name),
    provider: "computer",
    providerAgentName: agent.name,
    agentId: agent.agentSlug,
    transport: "remote-websocket",
    status: "saved",
    ownedByCurrentUser: true,
    connectedBy: actorId ? ((await resolveUserRefs([actorId])).get(actorId) ?? null) : null,
    computer: { id: computer.id, name: computer.name, online: computer.online },
  };
}
