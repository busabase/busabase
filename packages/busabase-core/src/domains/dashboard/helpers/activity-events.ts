import type {
  ActivityItemVO,
  AuditEventVO,
  SourceAttributionVO,
  UserRefVO,
} from "busabase-contract/types";
import { fmt } from "../../../i18n/fmt";
import { type CoreI18nMessages, coreMessagesEn } from "../../../i18n/messages";
import {
  getChangeRequestScopeName,
  getChangeRequestSummary,
  getChangeRequestTitle,
  getOperationImpact,
  getOperationLabel,
  getOperationTitle,
  getRecordTitle,
} from "./change-request";
import { formatOpaqueUserId, formatUserRefLabel, shortIdentifier } from "./format";
import { nodeHref } from "./node-href";
import { resolveSubmissionIdentity } from "./source-attribution";

type AuditItem = Extract<ActivityItemVO, { kind: "audit" }>;

export type ActivityEventTone = "audit" | "change_request" | "operation" | "commit" | "record";

export interface ActivityEvent {
  id: string;
  /** Whoever did it, when that is somebody who can be named. */
  actor?: UserRefVO | null;
  actorName: string;
  actorImage?: string | null;
  actionLabel: string;
  provenance?: ActivityProvenance;
  title: string;
  body: string;
  /** Where it opens, or null when there is nothing to open. */
  href: string | null;
  sourceLabel?: string;
  timestamp: string;
  tone: ActivityEventTone;
}

export interface ActivityProvenance {
  byline: string;
  channelLabel?: string;
  credentialLabel?: string;
  ownerLabel?: string;
}

const UPPERCASE_ACTOR_TOKENS = new Set(["ai", "api", "cms", "crm", "seo", "ui", "ux"]);

const titleCaseActorToken = (value: string) => {
  const lower = value.toLowerCase();
  if (UPPERCASE_ACTOR_TOKENS.has(lower)) {
    return lower.toUpperCase();
  }
  return value ? `${value.slice(0, 1).toUpperCase()}${value.slice(1).toLowerCase()}` : "";
};

const humanizeActivityActorId = (fallbackId: string | null | undefined) => {
  const id = fallbackId?.trim();
  if (!id || id.length > 48 || /^[0-9a-f]{8}-[0-9a-f]{4}/i.test(id)) {
    return null;
  }
  if (!/^[a-z][a-z0-9._-]*$/i.test(id)) {
    return null;
  }
  const parts = id
    .split(/[._-]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0 || parts.length > 4 || parts.some((part) => part.length > 16)) {
    return null;
  }
  return parts.map(titleCaseActorToken).join(" ");
};

const getActor = (
  user: UserRefVO | null | undefined,
  fallbackId: string | null | undefined,
  messages?: CoreI18nMessages,
) => ({
  image: user?.image ?? null,
  name: user
    ? formatUserRefLabel(user, fallbackId, messages)
    : (humanizeActivityActorId(fallbackId) ?? formatOpaqueUserId(fallbackId, messages)),
});

const buildActivityIdentity = (
  user: UserRefVO | null | undefined,
  fallbackId: string | null | undefined,
  sourceAttribution: SourceAttributionVO | null | undefined,
  messages?: CoreI18nMessages,
) => {
  const actor = getActor(user, fallbackId, messages);
  const identity = resolveSubmissionIdentity(user, fallbackId, sourceAttribution, messages);
  return {
    image: actor.image,
    name: identity.ownerLabel,
    provenance: identity.activityByline
      ? {
          byline: identity.activityByline,
          channelLabel: identity.channelLabel ?? undefined,
          credentialLabel: identity.credentialLabel ?? undefined,
        }
      : undefined,
  };
};

/** The row names who sent the change, and somebody else may have approved or merged it. */
const getChangeRequestActionLabel = (
  item: Extract<ActivityItemVO, { kind: "change_request" }>,
  { activity }: CoreI18nMessages = coreMessagesEn,
) => {
  if (item.changeRequest.status === "merged") return activity.gotChangeRequestMerged;
  if (item.changeRequest.status === "approved") return activity.gotChangeRequestApproved;
  return activity.openedChangeRequest;
};

/** What somebody did, for an action that has words of its own. */
const wordsOf = (
  action: string,
  { activity: { actions } }: CoreI18nMessages = coreMessagesEn,
): string | null =>
  Object.hasOwn(actions, action) ? actions[action as keyof typeof actions] : null;

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

/** What somebody can do now, or who can see it now: "Can edit", "Admin", "Everyone in the space". */
const levelOf = (
  { role, capability, to }: Record<string, unknown>,
  { activity: { levels }, permissions }: CoreI18nMessages,
): string | null => {
  const names: Record<string, string> = {
    ...levels,
    read: permissions.roleRead,
    changeRequest: permissions.roleChangeRequest,
    write: permissions.roleWrite,
    manage: permissions.roleManage,
    private: permissions.accessRestrictedDefault,
    workspace: permissions.everyone,
  };
  // A page with no setting of its own follows the folder it is in.
  const level = to === null ? "inherited" : (role ?? capability ?? to);
  return typeof level === "string" && Object.hasOwn(names, level) ? names[level] : null;
};

/** What an event with words of its own is about, and what else it names. */
const auditSubject = (
  {
    auditEvent: { action, metadata, recordId, changeRequestId },
    changeRequest,
    node,
    record,
    task,
  }: AuditItem,
  messages: CoreI18nMessages = coreMessagesEn,
): { title: string; body: string } => {
  const named = [
    text(metadata.principalName),
    text(metadata.name) ?? text(metadata.agentSlug),
    text(metadata.hostname),
  ].filter((name) => name !== null);
  const level = levelOf(metadata, messages);
  const content =
    node?.name ??
    task?.title ??
    (record
      ? getRecordTitle(record, messages)
      : recordId
        ? shortIdentifier(recordId)
        : changeRequest
          ? getChangeRequestTitle(changeRequest, messages)
          : changeRequestId
            ? messages.activity.changeRequest
            : // The node's id stays with the event when the node itself is purged.
              metadata.nodeId || action === "node.purged"
              ? (text(metadata.slug) ?? messages.activity.deletedContent)
              : null);
  const [title, ...rest] = content
    ? [content, ...named]
    : [...named, ...(named.length > 0 ? [] : [messages.activity.wholeSpace])];
  return { title, body: [...rest, ...(level ? [level] : [])].join(" · ") };
};

const getAuditActionLabel = (event: AuditEventVO, messages?: CoreI18nMessages) => {
  if (event.action === "record.viewed") {
    return messages?.activity.viewedRecord ?? "viewed a record";
  }
  const { activity } = messages ?? coreMessagesEn;
  switch (event.action) {
    case "change_request.created":
    case "change_request.updated":
    case "change_request.deleted":
      return activity.openedChangeRequest;
    case "change_request.reviewed":
      return event.metadata.verdict === "approved"
        ? activity.approvedChangeRequest
        : activity.reviewedChangeRequest;
    case "change_request.merged":
      return activity.mergedChangeRequest;
  }
  const words = wordsOf(event.action, messages);
  if (words) return words;
  return messages?.activity.recordedAuditEvent ?? "recorded an audit event";
};

/** "task.created" is about a task; its words are kept apart from content's. */
const taskActionOf = ({
  action,
  metadata,
}: Pick<AuditEventVO, "action" | "metadata">):
  | keyof CoreI18nMessages["activity"]["taskActions"]
  | null => {
  if (action === "task.reassigned" && metadata.left) return "left";
  if (action === "task.left") return metadata.person ? "took_out" : "stepped_out";
  const [subject, name] = action.split(".");
  return subject === "task" && name && name in coreMessagesEn.activity.taskActions
    ? (name as keyof CoreI18nMessages["activity"]["taskActions"])
    : null;
};

const directAuditActionKeys = {
  "base.created": "baseCreated",
  "field.created": "fieldCreated",
  "doc.created": "docCreated",
  "doc.updated": "docUpdated",
  "file.created": "fileCreated",
  "skill.created": "skillCreated",
  "drive.created": "driveCreated",
  "airapp.created": "airappCreated",
  "asset.deleted": "assetDeleted",
  "asset.metadata_updated": "assetMetadataUpdated",
  "asset.text_written": "assetTextWritten",
  "asset.text_marked_none": "assetTextMarkedNone",
} as const satisfies Partial<
  Record<AuditEventVO["action"], keyof CoreI18nMessages["activity"]["auditActions"]>
>;

const getReviewVerdictLabel = (verdict: unknown, messages: CoreI18nMessages): string => {
  switch (verdict) {
    case "approved":
      return messages.activity.verdictApproved;
    case "changes_requested":
      return messages.activity.verdictChangesRequested;
    case "rejected":
      return messages.activity.verdictRejected;
    default:
      return messages.activity.verdictReviewed;
  }
};

/** Which change somebody sent, reviewed or merged, and what a review came to. */
const changeRequestSubject = (
  { auditEvent: { action, metadata }, changeRequest }: AuditItem,
  messages: CoreI18nMessages = coreMessagesEn,
): { title: string; body: string } | null =>
  changeRequest && action.startsWith("change_request.")
    ? {
        title: getChangeRequestTitle(changeRequest, messages),
        body:
          action === "change_request.reviewed" && metadata.verdict !== "approved"
            ? getReviewVerdictLabel(metadata.verdict, messages)
            : getChangeRequestSummary(changeRequest, messages),
      }
    : null;

export const getLocalizedAuditEventTitle = (event: AuditEventVO, messages: CoreI18nMessages) => {
  if (event.action === "record.viewed") {
    return fmt(messages.activity.recordViewed, {
      title: String(event.metadata.title ?? shortIdentifier(event.recordId)),
    });
  }
  if (event.action === "change_request.created") {
    return messages.activity.createChangeRequestOpened;
  }
  if (event.action === "change_request.updated") {
    return messages.activity.updateChangeRequestOpened;
  }
  if (event.action === "change_request.deleted") {
    return messages.activity.deleteChangeRequestOpened;
  }
  if (event.action === "change_request.reviewed") {
    return fmt(messages.activity.changeRequestReviewed, {
      verdict: getReviewVerdictLabel(event.metadata.verdict, messages),
    });
  }
  if (event.action === "change_request.merged") return messages.activity.changeRequestMerged;
  const actionKey = directAuditActionKeys[event.action as keyof typeof directAuditActionKeys];
  return actionKey
    ? messages.activity.auditActions[actionKey]
    : (wordsOf(event.action, messages) ?? messages.activity.recordedAuditEvent);
};

export const getAuditEventTitle = (event: AuditEventVO) =>
  getLocalizedAuditEventTitle(event, coreMessagesEn);

/**
 * Format ONE server-paginated activity descriptor into a renderable ActivityEvent
 * (title / body / href), applying i18n on the client. The server (activity.listPaged)
 * merges + paginates the four event sources; this only renders a single item, so
 * the whole change-request / record / audit tables never reach the browser.
 * Returns null for an operation whose parent CR didn't carry it (shouldn't happen).
 */
export const buildActivityEventFromItem = (
  item: ActivityItemVO,
  messages?: CoreI18nMessages,
): ActivityEvent | null => {
  if (item.kind === "change_request") {
    const changeRequest = item.changeRequest;
    const actor = buildActivityIdentity(
      changeRequest.submittedByUser,
      changeRequest.submittedBy,
      changeRequest.sourceAttribution,
      messages,
    );
    const scopeName = getChangeRequestScopeName(changeRequest, messages);
    const title = getChangeRequestTitle(changeRequest, messages);
    return {
      actionLabel: getChangeRequestActionLabel(item, messages),
      actor: changeRequest.submittedByUser,
      actorImage: actor.image,
      actorName: actor.name,
      body: getChangeRequestSummary(changeRequest, messages),
      href: `/inbox/${changeRequest.id}`,
      id: `changeRequest:${changeRequest.id}:updated`,
      provenance: actor.provenance,
      sourceLabel: scopeName,
      timestamp: item.timestamp,
      title,
      tone: "change_request",
    };
  }

  if (item.kind === "operation") {
    const operation = item.changeRequest.operations.find((op) => op.id === item.operationId);
    if (!operation) return null;
    const actor = getActor(
      operation.headCommit.authorUser ?? item.changeRequest.submittedByUser,
      operation.headCommit.author ?? item.changeRequest.submittedBy,
      messages,
    );
    const identity = buildActivityIdentity(
      operation.headCommit.authorUser ?? item.changeRequest.submittedByUser,
      operation.headCommit.author ?? item.changeRequest.submittedBy,
      item.changeRequest.sourceAttribution,
      messages,
    );
    const sourceLabel = fmt(messages?.activity.commitRef ?? "commit {id}", {
      id: shortIdentifier(operation.headCommitId),
    });
    return {
      actionLabel:
        operation.status === "pending"
          ? (messages?.activity.proposedOperation ?? "proposed an operation")
          : (messages?.activity.committedOperation ?? "committed an operation"),
      actor: operation.headCommit.authorUser ?? item.changeRequest.submittedByUser,
      actorImage: identity.image ?? actor.image,
      actorName: identity.name,
      body: `${getOperationLabel(operation, messages)} · ${getOperationImpact(operation, messages)}`,
      href: `/inbox/${item.changeRequest.id}/${operation.id}`,
      id: `operation:${operation.id}`,
      provenance: identity.provenance,
      sourceLabel,
      timestamp: item.timestamp,
      title: getOperationTitle(
        operation,
        item.changeRequest.base,
        messages,
        item.changeRequest.node,
      ),
      tone: operation.status === "pending" ? "operation" : "commit",
    };
  }

  if (item.kind === "record") {
    const record = item.record;
    const actor = buildActivityIdentity(
      record.headCommit.authorUser ?? record.createdByUser,
      record.headCommit.author ?? record.createdBy,
      null,
      messages,
    );
    return {
      actionLabel:
        record.status === "archived"
          ? (messages?.activity.archivedRecord ?? "archived a record")
          : (messages?.activity.updatedRecord ?? "updated a record"),
      actor: record.headCommit.authorUser ?? record.createdByUser,
      actorImage: actor.image,
      actorName: actor.name,
      body: fmt(messages?.activity.headCommit ?? "head commit {id}", {
        id: shortIdentifier(record.headCommitId),
      }),
      href: `/base/${record.base.slug}/${record.id}`,
      id: `record:${record.id}`,
      provenance: actor.provenance,
      sourceLabel: record.base.name,
      timestamp: item.timestamp,
      title: getRecordTitle(record, messages),
      tone: "record",
    };
  }

  const event = item.auditEvent;
  const taskAction = taskActionOf(event);
  const subject = wordsOf(event.action)
    ? auditSubject(item, messages)
    : changeRequestSubject(item, messages);
  const actor = buildActivityIdentity(
    event.actor,
    event.actorId,
    event.sourceAttribution,
    messages,
  );
  return {
    actionLabel: taskAction
      ? (messages ?? coreMessagesEn).activity.taskActions[taskAction]
      : getAuditActionLabel(event, messages),
    actor: event.actor,
    actorImage: actor.image,
    actorName: actor.name,
    body: subject?.body ?? "",
    href: item.task
      ? `/tasks/${item.task.id}`
      : event.recordId
        ? `/base/${item.record?.base.slug ?? "unknown"}/${event.recordId}`
        : event.changeRequestId
          ? `/inbox/${event.changeRequestId}`
          : item.node
            ? nodeHref(item.node)
            : null,
    id: `audit:${event.id}`,
    provenance: actor.provenance,
    sourceLabel: item.task
      ? (messages ?? coreMessagesEn).nav.tasks
      : event.recordId
        ? item.record?.base.name
        : event.changeRequestId
          ? item.changeRequest
            ? getChangeRequestScopeName(item.changeRequest, messages)
            : (messages?.activity.changeRequest ?? "change request")
          : subject
            ? undefined
            : (messages?.activity.audit ?? "audit"),
    timestamp: item.timestamp,
    title: taskAction
      ? (item.task?.title ?? (messages ?? coreMessagesEn).nav.tasks)
      : subject
        ? subject.title
        : event.action === "record.viewed"
          ? String(event.metadata.title ?? shortIdentifier(event.recordId))
          : messages
            ? getLocalizedAuditEventTitle(event, messages)
            : getAuditEventTitle(event),
    tone: "audit",
  };
};

/** The change request a row tells of, and whose name it carries. */
const changeOf = (item: ActivityItemVO): { id: string; by: string } | null => {
  if (item.kind === "change_request") {
    return { id: item.changeRequest.id, by: item.changeRequest.submittedBy };
  }
  if (item.kind === "operation") {
    const { id, operations, submittedBy } = item.changeRequest;
    const author = operations.find((operation) => operation.id === item.operationId)?.headCommit
      .author;
    // Without accounts, `producer` is written for whoever sent the change.
    return { id, by: !author || author === "producer" ? submittedBy : author };
  }
  if (item.kind === "record") return null;
  const { action, actorId, changeRequestId } = item.auditEvent;
  return changeRequestId && action.startsWith("change_request.")
    ? { id: changeRequestId, by: actorId }
    : null;
};

/** Whether an event says what the row of a change request would say. */
const isSaidBy = (status: string, item: ActivityItemVO): boolean => {
  if (item.kind !== "audit") return false;
  const { action } = item.auditEvent;
  if (status === "merged") return action === "change_request.merged";
  if (status === "approved") return action === "change_request.reviewed";
  return ["created", "updated", "deleted"].some((name) => action === `change_request.${name}`);
};

/** How many rows one thing somebody did can take, before `withoutRepeats`. */
export const MOST_REPEATS = 3;

/**
 * Somebody who sends one change leaves three rows at the same moment: the event, the
 * change request and its only operation. Of those next to each other the one that says
 * most stays. The operations of a larger change stay too: each names something else.
 */
export const withoutRepeats = (items: readonly ActivityItemVO[]): ActivityItemVO[] => {
  const runs: ActivityItemVO[][] = [];
  let last: ReturnType<typeof changeOf> = null;
  for (const item of items) {
    const change = changeOf(item);
    if (change && last && change.id === last.id && change.by === last.by) runs.at(-1)?.push(item);
    else runs.push([item]);
    last = change;
  }
  return runs.flatMap((run) =>
    run.filter((item) => {
      if (item.kind === "change_request") {
        return !run.some((other) => isSaidBy(item.changeRequest.status, other));
      }
      if (item.kind === "operation" && item.changeRequest.operationCount === 1) {
        return run.every(({ kind }) => kind === "operation");
      }
      return true;
    }),
  );
};
