import type { NodeType } from "busabase-contract/domains";
import type { ActivityItemVO } from "busabase-contract/types";
import {
  type ActivityEventTone,
  buildActivityEventFromItem as buildSharedActivityEvent,
} from "busabase-core/dashboard/activity-events";
import { coreMessagesEn } from "busabase-core/i18n/messages";
import { dashboardZhCN } from "busabase-core/i18n/zh-CN";
import type { Href } from "expo-router";
import { getMobileNodeDestination } from "~/domains/workspace/utils/node-navigation";
import type { Locale } from "~/i18n/messages";

export type ActivityTone = ActivityEventTone;

export interface ActivityEvent {
  id: string;
  /** What it is about. */
  title: string;
  /** Who did what. */
  byline: string;
  tone: ActivityTone;
  timestamp: string;
  /** Where it opens, or null when this app has no page for it. */
  href: Href | null;
}

const hrefOf = (item: ActivityItemVO): Href | null => {
  if (item.kind === "change_request") {
    return { pathname: "/change-requests/[id]", params: { id: item.changeRequest.id } };
  }
  if (item.kind === "operation") {
    return {
      pathname: "/change-requests/[id]/operations/[operationId]",
      params: { id: item.changeRequest.id, operationId: item.operationId },
    };
  }
  if (item.kind === "record") {
    return { pathname: "/records/[id]", params: { id: item.record.id } };
  }
  const { recordId, changeRequestId } = item.auditEvent;
  if (item.task) return { pathname: "/tasks/[id]", params: { id: item.task.id } };
  if (recordId) return { pathname: "/records/[id]", params: { id: recordId } };
  if (changeRequestId) {
    return { pathname: "/change-requests/[id]", params: { id: changeRequestId } };
  }
  if (!item.node) return null;
  const destination = getMobileNodeDestination({ ...item.node, type: item.node.type as NodeType });
  return destination.status === "ready"
    ? ({ pathname: destination.pathname, params: destination.params } as Href)
    : null;
};

/** The web's words for what happened, in the app's language, with this app's pages behind them. */
export function buildActivityEvents(
  items: readonly ActivityItemVO[],
  locale: Locale,
): ActivityEvent[] {
  const messages = locale === "zh-CN" ? dashboardZhCN : coreMessagesEn;
  return items.flatMap((item): ActivityEvent[] => {
    const event = buildSharedActivityEvent(item, messages);
    if (!event) return [];
    return [
      {
        id: event.id,
        title: event.title,
        byline: `${event.actorName} ${event.actionLabel}`,
        tone: event.tone,
        timestamp: event.timestamp,
        href: hrefOf(item),
      },
    ];
  });
}
