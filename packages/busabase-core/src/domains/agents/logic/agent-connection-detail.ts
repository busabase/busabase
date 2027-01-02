import { ORPCError } from "@orpc/server";
import {
  type AgentConnectionDetailVO,
  AgentConnectionNameSchema,
} from "busabase-contract/domains/agents/types";
import { noteAuditEvent } from "../../../logic/audit-writer";
import { ownConnectionName, saveConnectionName } from "./agent-connection-name";
import { getBudaConnectionDetail } from "./buda-connection";
import { getComputerAgentDetail } from "./computer-agents";
import { getRouterConnectionDetail } from "./router-connection";

export async function getAgentConnectionDetail(slug: string): Promise<AgentConnectionDetailVO> {
  const detail = slug.startsWith("acprouter:")
    ? await getRouterConnectionDetail(slug)
    : slug === "buda" || slug.startsWith("buda:")
      ? await getBudaConnectionDetail(slug)
      : await getComputerAgentDetail(slug);
  if (!detail)
    throw new ORPCError("NOT_FOUND", {
      message: "This saved agent connection is no longer available.",
    });
  return detail;
}

/**
 * What Activity calls an agent: the name people see on its connection, the name
 * the caller gave one that is gone, or `fallback`, what the agent calls itself.
 * Never throws: a name is not worth failing the action it describes.
 */
export async function shownAgentName(slug: string, fallback: string): Promise<string> {
  const detail = await getAgentConnectionDetail(slug).catch(() => null);
  return detail?.agentName ?? (await ownConnectionName(slug, fallback).catch(() => fallback));
}

export async function renameAgentConnection(
  slug: string,
  inputName: string,
): Promise<AgentConnectionDetailVO> {
  const parsed = AgentConnectionNameSchema.safeParse(inputName);
  if (!parsed.success)
    throw new ORPCError("BAD_REQUEST", {
      message: "Use an agent name between 1 and 100 characters.",
    });
  const detail = await getAgentConnectionDetail(slug);
  if (!detail.ownedByCurrentUser)
    throw new ORPCError("FORBIDDEN", {
      message: "Only the connection owner can rename this agent.",
    });
  await saveConnectionName(detail.slug, parsed.data);
  if (parsed.data !== detail.agentName)
    await noteAuditEvent({
      action: "agent.renamed",
      metadata: { agentSlug: detail.slug, name: parsed.data, from: detail.agentName },
    });
  return { ...detail, agentName: parsed.data };
}
