import type { AgentConnectionVO } from "busabase-contract/domains/agents/types";
import { Bot, CircleAlert, MessageCircleMore, TriangleAlert, Unplug } from "lucide-react";
import type { NavItem } from "openlib/ui/dashboard";
import { getAgentConnectionState } from "../../agents/utils/agent-connection-state";

/** Already-localized marker labels — `agentAvailabilityCopy(locale)` carries all four. */
export interface SidebarAgentMarkerLabels {
  disconnected: string;
  replying: string;
  waiting: string;
  failed: string;
}

/**
 * The agent page a sidebar row opens: the same `/agents/:slug` route the Agents
 * list navigates to, slug written the same raw way, so the row lights up as
 * active whichever of the two entry points got you there.
 */
export const agentDetailHref = (slug: string): string => `/agents/${slug}`;

/**
 * The one state marker worth showing on an idle row, or none.
 *
 * Only states that change what you would do next: an agent waiting on you, one
 * that is mid-reply, one whose last chat failed, and one that is no longer
 * connected (still listed, because its past conversations stay readable). A
 * connected, idle agent carries no marker — that is the normal case, and
 * marking it would make the markers that matter harder to spot.
 */
const markerFor = (
  connection: AgentConnectionVO,
  labels: SidebarAgentMarkerLabels,
): Pick<NavItem, "statusIcon" | "statusIconTitle" | "statusIconTone"> => {
  const state = getAgentConnectionState(connection);
  if (state === "disconnected") {
    return { statusIcon: Unplug, statusIconTitle: labels.disconnected, statusIconTone: "muted" };
  }
  switch (connection.latest?.status) {
    case "waiting_permission":
      return { statusIcon: CircleAlert, statusIconTitle: labels.waiting };
    case "busy":
      return { statusIcon: MessageCircleMore, statusIconTitle: labels.replying };
    case "failed":
      return { statusIcon: TriangleAlert, statusIconTitle: labels.failed };
    default:
      return {};
  }
};

/**
 * Rows for the sidebar's "Agents" filter.
 *
 * Plain navigation rows, like Recent and Shared: an agent is not a node, so
 * there is no node "•••" menu to borrow, and the agent's own page is where
 * disconnecting and the rest live.
 *
 * Connected agents first, then the disconnected ones kept for their history;
 * each part by name, locale-aware so CJK names do not sort by code point. The
 * server's order is transport-by-transport, which reads as random here.
 */
export const buildAgentNavItems = (
  connections: readonly AgentConnectionVO[],
  labels: SidebarAgentMarkerLabels,
  locale: string,
): NavItem[] => {
  const isDisconnected = (connection: AgentConnectionVO) =>
    getAgentConnectionState(connection) === "disconnected";
  return [...connections]
    .sort(
      (a, b) =>
        Number(isDisconnected(a)) - Number(isDisconnected(b)) ||
        a.agentName.localeCompare(b.agentName, locale),
    )
    .map((connection) => ({
      title: connection.agentName,
      url: agentDetailHref(connection.slug),
      icon: Bot,
      ...markerFor(connection, labels),
    }));
};
