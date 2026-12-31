import "server-only";

import type { ActivityNodeVO } from "busabase-contract/contract/activity-schemas";
import type { AuditEventVO } from "busabase-contract/types";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { getContextSpaceId, resolveContextTeams, resolveUserRefs } from "../context";
import { getDb } from "../db";
import { type AuditEventPO, busabaseNodes } from "../db/schema";
import { applyPlaybookAttributionVisibility } from "../domains/playbooks/logic/playbook-attribution";
import { toAuditEventVO } from "./vo";

/**
 * From stored audit events to what a reader gets, for every list that shows them.
 * The caller has already decided which ones this reader may see.
 */

/** The other person or group in an event ("gave X access"): `principalType` + `principalId`. */
const principalOf = ({ metadata }: AuditEventPO) => {
  const { principalType: type, principalId: id } = metadata;
  return (type === "user" || type === "team") && typeof id === "string" ? { type, id } : null;
};

export const hydrateAuditEvents = async (events: AuditEventPO[]): Promise<AuditEventVO[]> => {
  const principals = events.map(principalOf);
  const idsOf = (type: "user" | "team") => [
    ...new Set(principals.flatMap((one) => (one?.type === type ? [one.id] : []))),
  ];
  const [users, teams] = await Promise.all([
    resolveUserRefs([...events.map((event) => event.actorId), ...idsOf("user")]),
    resolveContextTeams(idsOf("team")),
  ]);
  return applyPlaybookAttributionVisibility(
    events.map((event, index) => {
      const vo = toAuditEventVO(event, users);
      const principal = principals[index];
      if (!principal) return vo;
      const principalName =
        principal.type === "team"
          ? teams.get(principal.id)
          : (users.get(principal.id)?.name ?? users.get(principal.id)?.email);
      return principalName ? { ...vo, metadata: { ...vo.metadata, principalName } } : vo;
    }),
  );
};

/**
 * The nodes the events are about, by id, with the name and address they have now.
 * A purged one has neither: its row stays, but there is no page to go to.
 */
export const loadActivityNodes = async (
  events: { nodeId?: string | null }[],
): Promise<Map<string, ActivityNodeVO>> => {
  const ids = [...new Set(events.flatMap((event) => event.nodeId ?? []))];
  if (ids.length === 0) return new Map();
  const db = await getDb();
  const nodes = await db
    .select({
      id: busabaseNodes.id,
      type: busabaseNodes.type,
      slug: busabaseNodes.slug,
      name: busabaseNodes.name,
    })
    .from(busabaseNodes)
    .where(
      and(
        inArray(busabaseNodes.id, ids),
        eq(busabaseNodes.spaceId, getContextSpaceId()),
        isNull(busabaseNodes.deletedAt),
      ),
    );
  return new Map(nodes.map((node) => [node.id, node]));
};
