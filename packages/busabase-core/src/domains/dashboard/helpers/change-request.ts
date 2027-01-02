import { getNodeType, OPERATION_KINDS, OPERATION_META } from "busabase-contract/domains";
import type {
  BaseVO,
  ChangeRequestVO,
  NodeVO,
  OperationKind,
  OperationVO,
  RecordVO,
  RestoredSlugChangeVO,
} from "busabase-contract/types";
import { iStringParse, iStringSchema } from "openlib/i18n/i-string";
import { fmt } from "../../../i18n/fmt";
import { type CoreI18nMessages, coreMessagesEn } from "../../../i18n/messages";
import { writtenMessage } from "../../../logic/commit-message";
import { isFileFieldType } from "../../base/field-types";
import { getPrimaryField } from "../../base/utils/primary-field";
import { isListPayloadLongTextOmitted, isListPayloadOmitted } from "../utils/list-payload-preview";
import { fieldPreviewText, getFieldName, getFieldPreviewText } from "./field";
import { fieldValueToString, shortIdentifier } from "./format";
import { nodeTypeLabel } from "./node-type-label";

// A commit's `name` may be a multilingual field name (iString record) — resolve
// it to a display string instead of JSON-stringifying it into the title.
const nameToString = (value: unknown): string => {
  const parsed = iStringSchema.safeParse(value);
  return parsed.success ? iStringParse(parsed.data) : fieldValueToString(value);
};

/**
 * Chip / pill styling for a change-request status.
 *
 * The fill is 17%. It used to be 10%, tuned against the old pure-white
 * ground; on the cool-cement ground (#F1F3F3) the chips read as barely-there
 * smudges, so it went up to 17% — the AA ceiling on that ground.
 *
 * The content ground is white again (#FFFFFF, 2026-12). White only raises the
 * contrast of the `-strong` text colours; measured on #FFFFFF:
 *
 *   fill      8%     10%    12%    15%    17%    20%
 *   merged    5.55   5.42   5.30   5.12   5.01   4.83
 *   review    5.35   5.26   5.17   5.03   4.95   4.82
 *   rejected  5.81   5.66   5.51   5.30   5.16   4.96
 *
 * 17% stays. Pills are borderless (the call site omits `border`); the
 * `border-*` colour here is only drawn by the small status dots that pass
 * `border`. Re-run the check before changing the fill or any
 * `--color-*-strong` value in both apps' global.css.
 */
export const statusTone = (status: string) => {
  if (status === "merged" || status === "approved") {
    return "border-merged/35 bg-merged/17 text-merged-strong dark:text-merged-soft";
  }
  if (status === "conflict" || status === "rejected" || status === "abandoned") {
    return "border-rejected/35 bg-rejected/17 text-rejected-strong dark:text-rejected-soft";
  }
  return "border-review/35 bg-review/17 text-review-strong dark:text-review-soft";
};

/**
 * Solid state colour for the 3px rail on the left edge of a review-queue row.
 *
 * This is what actually gives a dense list its colour rhythm: the eye scans the
 * left edge instead of hunting for the chip on the right of every row. Returns
 * the bare token (no opacity) — the rail is small enough that a tint would
 * disappear against the ground.
 */
export const statusAccent = (status: string) => {
  if (status === "merged" || status === "approved") return "bg-merged";
  if (status === "conflict" || status === "rejected" || status === "abandoned") {
    return "bg-rejected";
  }
  return "bg-review";
};

export const changeRequestStatusLabel = (status: string, messages?: CoreI18nMessages) => {
  if (status === "in_review") {
    return messages?.status.inReview ?? "In review";
  }
  if (status === "changes_requested") {
    return messages?.status.changesRequested ?? "Changes requested";
  }
  if (status === "conflict") {
    return messages?.status.conflict ?? "Conflict";
  }
  if (status === "rejected" || status === "abandoned") {
    return messages?.status.closed ?? "Closed";
  }
  if (status === "approved") {
    return messages?.inbox.approved ?? "Approved";
  }
  if (status === "merged") {
    return messages?.inbox.merged ?? "Merged";
  }
  return status.charAt(0).toUpperCase() + status.slice(1);
};

export const operationOrder: OperationKind[] = [
  "record_create",
  "record_update",
  "record_delete",
  "record_variant",
  "record_layout_create",
  "record_layout_update",
  "record_layout_delete",
  "record_layout_restore",
  "view_create",
  "view_update",
  "view_delete",
  "node_create",
  "node_rename",
  "node_delete",
  "node_move",
  "skill_file_create",
  "skill_file_update",
  "skill_file_delete",
  "skill_metadata_update",
  "drive_file_create",
  "drive_file_update",
  "drive_file_delete",
  "drive_metadata_update",
  "airapp_file_create",
  "airapp_file_update",
  "airapp_file_delete",
  "airapp_metadata_update",
];

// Operation labels/tones come from the node-type registry (single source of truth).
export const operationMeta = OPERATION_META;

export const operationLabelKeys: Record<OperationKind, keyof CoreI18nMessages["operation"]> = {
  drive_file_create: "driveFileCreate",
  drive_file_delete: "driveFileDelete",
  drive_file_update: "driveFileUpdate",
  drive_metadata_update: "driveMetadataUpdate",
  airapp_file_create: "airappFileCreate",
  airapp_file_delete: "airappFileDelete",
  airapp_file_update: "airappFileUpdate",
  airapp_metadata_update: "airappMetadataUpdate",
  node_create: "nodeCreate",
  node_delete: "nodeDelete",
  node_move: "nodeMove",
  node_rename: "nodeRename",
  node_restore: "nodeRestore",
  base_add_field: "baseAddField",
  base_archive: "baseArchive",
  base_convert_field: "baseConvertField",
  base_delete_field: "baseDeleteField",
  base_reorder_fields: "baseReorderFields",
  base_restore: "baseRestore",
  base_restore_field: "baseRestoreField",
  base_update_field: "baseUpdateField",
  doc_update: "docUpdate",
  folder_update: "folderUpdate",
  whiteboard_document_update: "whiteboardDocumentUpdate",
  workflow_document_update: "workflowDocumentUpdate",
  html_document_update: "htmlDocumentUpdate",
  file_version_update: "fileVersionUpdate",
  record_create: "recordCreate",
  record_delete: "recordDelete",
  record_restore: "recordRestore",
  record_update: "recordUpdate",
  record_variant: "recordVariant",
  skill_file_create: "skillFileCreate",
  skill_file_delete: "skillFileDelete",
  skill_file_update: "skillFileUpdate",
  skill_metadata_update: "skillMetadataUpdate",
  record_layout_create: "recordLayoutCreate",
  record_layout_update: "recordLayoutUpdate",
  record_layout_delete: "recordLayoutDelete",
  record_layout_restore: "recordLayoutRestore",
  view_create: "viewCreate",
  view_delete: "viewDelete",
  view_restore: "viewRestore",
  view_update: "viewUpdate",
};

const nodeActionLabelKeys: Record<string, keyof CoreI18nMessages["operation"]> = {
  create: "actionCreate",
  delete: "actionDelete",
  move: "actionMove",
  rename: "actionRename",
  restore: "actionRestore",
};

const getFieldString = (fields: Record<string, unknown>, key: string) => {
  const value = fields[key];
  return typeof value === "string" ? value : "";
};

export const getNodeOperationTypeLabel = (
  operation: OperationVO | null | undefined,
  messages?: CoreI18nMessages,
) => {
  if (!operation?.operation.startsWith("node_")) {
    return "";
  }

  const fields = operation.headCommit.payload;
  const nodeType = getFieldString(fields, "nodeType");
  if (!nodeType) return "";
  const known = getNodeType(nodeType)?.label ?? nodeType;
  const label = messages ? nodeTypeLabel(nodeType, messages) : known;
  // Mid-sentence in English. Other languages have their own rules (German nouns).
  return label === known ? label.toLowerCase() : label;
};

export const getOperationLabel = (
  operation: OperationVO | null | undefined,
  messages?: CoreI18nMessages,
) => {
  if (!operation) {
    return "";
  }

  if (operation.operation.startsWith("node_")) {
    const typeLabel = getNodeOperationTypeLabel(operation, messages);
    if (typeLabel) {
      const action = operation.operation.replace(/^node_/, "");
      const actionLabel = messages
        ? messages.operation[nodeActionLabelKeys[action] ?? "actionMove"]
        : `${action.charAt(0).toUpperCase()}${action.slice(1)}`;
      // "Create doc", but 创建文档: these languages put no space between the two.
      const space = /[\p{sc=Han}\p{sc=Kana}\p{sc=Hira}]$/u.test(actionLabel) ? "" : " ";
      return `${actionLabel}${space}${typeLabel}`;
    }
  }

  return messages
    ? messages.operation[operationLabelKeys[operation.operation]]
    : operationMeta[operation.operation].label;
};

export const getChangeRequestScopeName = (
  changeRequest: ChangeRequestVO,
  messages?: CoreI18nMessages,
) =>
  changeRequest.base?.name ??
  changeRequest.node?.name ??
  messages?.operation.nodeTree ??
  "Node tree";

export const getNodeHref = (node: NodeVO | null | undefined) => {
  if (!node) {
    return null;
  }
  if (node.type === "skill" || node.type === "drive" || node.type === "file") {
    return `/${node.type}/${node.slug}`;
  }
  if (node.type === "doc") {
    return `/doc/${node.slug}`;
  }
  if (node.type === "folder") {
    return `/folder/${node.slug}`;
  }
  return null;
};

export const getChangeRequestScopeHref = (changeRequest: ChangeRequestVO) =>
  changeRequest.base ? `/base/${changeRequest.base.slug}` : getNodeHref(changeRequest.node);

// Canonical target an operation points at, for "jump to" navigation. Null when
// there is nothing to open yet (e.g. a record create before it is merged).
export const getOperationTargetHref = (changeRequest: ChangeRequestVO, operation: OperationVO) => {
  const baseSlug = changeRequest.base?.slug;
  if (operation.operation.startsWith("record_layout_")) return null;
  if (baseSlug && operation.operation.startsWith("record_")) {
    const recordId = operation.targetRecordId ?? operation.mergedRecordId;
    return recordId ? `/base/${baseSlug}/${recordId}` : null;
  }
  if (baseSlug && operation.operation.startsWith("view_")) {
    const viewId = operation.targetViewId ?? operation.mergedViewId;
    return viewId ? `/base/${baseSlug}/${viewId}` : null;
  }
  return getNodeHref(changeRequest.node);
};

export const getOperationTargetLabel = (operation: OperationVO, messages?: CoreI18nMessages) => {
  if (operation.operation.startsWith("view_")) {
    return messages?.operation.openView ?? "Open view";
  }
  if (operation.targetType === "node") {
    return messages?.operation.openNode ?? "Open node";
  }
  return messages?.operation.openRecord ?? "Open record";
};

/** "Priority", or "Priority (Text → Single select)": the column a schema change is about. */
const getSchemaSubject = (
  operation: OperationVO,
  base?: BaseVO | null,
  messages?: CoreI18nMessages,
): string => {
  const { payload } = operation.headCommit;
  if (operation.operation === "base_archive" || operation.operation === "base_restore") {
    return nameToString(payload.name) || base?.name || "";
  }
  if (operation.operation === "base_reorder_fields") return base?.name ?? "";
  // The name it is called now comes first: an update may be the one that renames it.
  const current = base?.fields.find((field) => field.id === payload.fieldId);
  const name = current ? iStringParse(current.name) : nameToString(payload.name);
  if (operation.operation !== "base_convert_field") return name;
  const typeName = (type: unknown) =>
    messages?.fieldTypes[type as keyof CoreI18nMessages["fieldTypes"]] ?? fieldValueToString(type);
  const types = `${typeName(payload.fromType)} → ${typeName(payload.newType)}`;
  return name ? `${name} (${types})` : types;
};

// Human-readable subject of an operation. For record operations the subject is
// the value of the base's PRIMARY field (lowest position — same convention as
// getRecordTitle), read from the head commit or, for updates/deletes that don't
// touch it, from the "before" values. Falls back to a title/name/subject slug
// guess (views and nodes carry their name there) or the skill file path.
// Empty string when the operation has no meaningful name.
export const getOperationSubject = (
  operation: OperationVO,
  base?: BaseVO | null,
  messages?: CoreI18nMessages,
  /** What the change is on, when it is on a single page. */
  node?: Pick<NodeVO, "id" | "name"> | null,
) => {
  if (operation.operation.startsWith("base_")) {
    return getSchemaSubject(operation, base, messages);
  }

  if (
    base &&
    operation.operation.startsWith("record_") &&
    !operation.operation.startsWith("record_layout_")
  ) {
    const primaryField = getPrimaryField(base);
    if (primaryField) {
      const subject =
        fieldPreviewText(
          operation.headCommit.payload[primaryField.slug],
          primaryField.type,
          messages,
        ) ||
        (operation.baseFields
          ? fieldPreviewText(operation.baseFields[primaryField.slug], primaryField.type, messages)
          : "");
      if (subject) {
        return subject;
      }
    }
  }

  const guessed =
    fieldValueToString(operation.headCommit.payload.title) ||
    nameToString(operation.headCommit.payload.name) ||
    fieldValueToString(operation.headCommit.payload.subject);
  if (guessed) {
    return guessed;
  }

  if (operation.operation.includes("_file_") && operation.filePath) {
    return operation.filePath;
  }

  // A new version of a File node: the reviewer recognizes the file by the name
  // of the one being uploaded, not by the commit id the generic fallback prints.
  if (operation.operation === "file_version_update") {
    return fieldValueToString(operation.headCommit.payload.fileName);
  }

  // New content for a page: the page's name, never the id of the commit.
  return node && operation.nodeId === node.id ? node.name : "";
};

export const getOperationTitle = (
  operation: OperationVO | null | undefined,
  base?: BaseVO | null,
  messages?: CoreI18nMessages,
  node?: Pick<NodeVO, "id" | "name"> | null,
) => {
  if (!operation) {
    return "";
  }

  const subject = getOperationSubject(operation, base, messages, node);
  if (subject) {
    return subject;
  }

  // The id of a commit tells nobody anything; that of a record or view at least tells two apart.
  const targetId =
    operation.targetRecordId ??
    operation.sourceRecordId ??
    operation.targetViewId ??
    operation.mergedViewId;
  const label = getOperationLabel(operation, messages);
  return targetId ? `${label} ${shortIdentifier(targetId)}` : label;
};

// The author's own explanation of an operation (its commit message), when it
// says more than a system default.
export const getOperationMessage = (operation: OperationVO | null | undefined) =>
  writtenMessage(operation?.headCommit.message) ?? "";

/**
 * The items a restore brought back under a new slug, because another item took
 * the old one while they sat in the Trash. Empty for every other change request,
 * including ones merged before the merge engine recorded this.
 */
export const getRestoredSlugChanges = (
  changeRequest: Pick<ChangeRequestVO, "mergeSummary">,
): RestoredSlugChangeVO[] => {
  const entries = (changeRequest.mergeSummary as { slugChanges?: unknown } | undefined)
    ?.slugChanges;
  if (!Array.isArray(entries)) return [];
  return entries.filter(
    (entry): entry is RestoredSlugChangeVO =>
      typeof entry === "object" &&
      entry !== null &&
      ["nodeId", "nodeType", "name", "fromSlug", "toSlug"].every(
        (key) => typeof (entry as Record<string, unknown>)[key] === "string",
      ),
  );
};

/**
 * The toast after a restore. When items had to move to a free slug it names the
 * new slug, because the old one now opens whatever took it.
 */
export const getRestoreToastMessage = (
  changeRequest: Pick<ChangeRequestVO, "mergeSummary">,
  copy: Pick<CoreI18nMessages["base"], "restoredWithNewSlug" | "restoredWithNewSlugs">,
  fallback: string,
): string => {
  const changes = getRestoredSlugChanges(changeRequest);
  const [only] = changes;
  if (changes.length === 1 && only) {
    return fmt(copy.restoredWithNewSlug, { name: only.name, from: only.fromSlug, to: only.toSlug });
  }
  if (changes.length > 1) {
    return fmt(copy.restoredWithNewSlugs, { count: changes.length });
  }
  return fallback;
};

export const getChangeRequestMessage = (changeRequest: ChangeRequestVO) =>
  getOperationMessage(changeRequest.primaryOperation);

export const getRecordTitle = (
  record: RecordVO | null | undefined,
  messages?: CoreI18nMessages,
) => {
  if (!record) {
    return messages?.common.record ?? "Record";
  }

  // The record title is the value of the Base's lowest-position field, not a
  // hard-coded title/name/subject guess. So a Base whose primary field is `name`, `title`,
  // or anything else displays correctly, and relation chips show that value.
  const primaryField = getPrimaryField(record.base);
  const primaryValue = primaryField ? record.headCommit.payload[primaryField.slug] : undefined;
  if (!primaryField || isListPayloadOmitted(primaryValue)) return shortIdentifier(record.id);
  const primary =
    primaryField.type === "select" || primaryField.type === "multiselect"
      ? getFieldPreviewText(primaryField, primaryValue, messages)
      : fieldPreviewText(primaryValue, primaryField.type, messages);
  return primary || shortIdentifier(record.id);
};

export const getOperationCounts = (operations: OperationVO[]) =>
  operations.reduce(
    (counts, operation) => {
      counts[operation.operation] += 1;
      return counts;
    },
    Object.fromEntries(OPERATION_KINDS.map((kind) => [kind, 0])) as Record<OperationKind, number>,
  );

const MANY_RECORDS_KEYS: Partial<Record<OperationKind, keyof CoreI18nMessages["operation"]>> = {
  record_create: "createRecords",
  record_update: "updateRecords",
  record_delete: "deleteRecords",
};

/** List responses carry the first few operations only; `operationCount` is the true number. */
const hasEveryOperation = ({ operationCount, operations }: ChangeRequestVO) =>
  operations.length >= operationCount;

/** "Create 5 records: Ada Lovelace, Alan Turing, …": how many, of what, and which ones. */
const getManyOperationsTitle = (changeRequest: ChangeRequestVO, messages: CoreI18nMessages) => {
  const { base, node, operationCount, operations } = changeRequest;
  const [first] = operations;
  const areAlike =
    hasEveryOperation(changeRequest) &&
    operations.every(({ operation }) => operation === first?.operation);
  // Of a big import only the first few are here, so what the others do is not known.
  const key = areAlike && first ? MANY_RECORDS_KEYS[first.operation] : undefined;
  const title = fmt(messages.operation[key ?? "multiOperationTitle"], { count: operationCount });
  const names = [
    ...new Set(operations.map((operation) => getOperationSubject(operation, base, messages, node))),
  ].filter(Boolean);
  if (names.length === 0) return title;
  const more = names.length < operationCount && !hasEveryOperation(changeRequest) ? "…" : "";
  return fmt(messages.operation.titleWithNames, {
    names: `${names.join(messages.operation.listSeparator)}${more}`,
    title,
  });
};

// Title: "<operation verb> <subject>", e.g.
// "Create Alice Johnson" or "Update view Weekly board" — never a bare commit id.
export const getChangeRequestTitle = (
  changeRequest: ChangeRequestVO,
  messages?: CoreI18nMessages,
) => {
  if (changeRequest.operationCount > 1) {
    return getManyOperationsTitle(changeRequest, messages ?? coreMessagesEn);
  }

  const operation = changeRequest.primaryOperation;
  if (!operation) {
    return messages
      ? fmt(messages.operation.untitledChangeRequest, {
          changeRequest: messages.activity.changeRequest,
        })
      : "Untitled change request";
  }

  const subject = getOperationSubject(operation, changeRequest.base, messages, changeRequest.node);
  if (subject) {
    return `${getOperationLabel(operation, messages)} ${subject}`;
  }

  return getOperationTitle(operation, changeRequest.base, messages, changeRequest.node);
};

export const getChangeRequestSummary = (
  changeRequest: ChangeRequestVO,
  messages?: CoreI18nMessages,
) => {
  const operationIndexes = new Map(operationOrder.map((operation, index) => [operation, index]));
  const counts = changeRequest.operations.reduce((items, operation) => {
    const label = getOperationLabel(operation, messages).toLowerCase();
    const current = items.get(label) ?? {
      count: 0,
      order: operationIndexes.get(operation.operation) ?? operationOrder.length,
    };
    items.set(label, { ...current, count: current.count + 1 });
    return items;
  }, new Map<string, { count: number; order: number }>());
  // A part of them would read as all of them: "5 create record" for an import of 50.
  const parts = (hasEveryOperation(changeRequest) ? [...counts.entries()] : [])
    .sort((first, second) => first[1].order - second[1].order || first[0].localeCompare(second[0]))
    .map(([label, item]) =>
      messages
        ? fmt(messages.operation.summaryItem, { count: item.count, label })
        : `${item.count} ${label}`,
    );

  if (parts.length > 0) {
    return parts.join(" · ");
  }

  return messages
    ? fmt(messages.operation.summaryFallback, {
        count: changeRequest.operationCount,
        item: changeRequest.operationCount === 1 ? messages.common.item : messages.common.items,
      })
    : `${changeRequest.operationCount} item${changeRequest.operationCount === 1 ? "" : "s"}`;
};

export const getChangeRequestOperationLabel = (
  changeRequest: ChangeRequestVO,
  messages?: CoreI18nMessages,
) =>
  messages
    ? fmt(
        changeRequest.operationCount === 1
          ? messages.operation.operationCount
          : messages.operation.operationCountPlural,
        {
          count: changeRequest.operationCount,
          operation: messages.activity.operation,
        },
      )
    : fmt("{count} {operation}{plural}", {
        count: changeRequest.operationCount,
        operation: "operation",
        plural: changeRequest.operationCount === 1 ? "" : "s",
      });

export const getChangeRequestRiskHints = (
  changeRequest: ChangeRequestVO,
  messages?: CoreI18nMessages,
) => {
  const hints = new Set<string>();
  if (isDestructiveChangeRequest(changeRequest)) {
    hints.add(messages?.operation.destructive ?? "destructive");
  }
  for (const operation of changeRequest.operations) {
    if (
      operation.operation.startsWith("record_") &&
      !operation.operation.startsWith("record_layout_")
    ) {
      const fields = operation.headCommit.payload;
      for (const [slug, value] of Object.entries(fields)) {
        const field = changeRequest.base?.fields.find((item) => item.slug === slug);
        if (field?.type === "html") {
          hints.add("HTML");
        }
        if (field?.type === "code") {
          hints.add((field.options.code?.language ?? "code").toUpperCase());
        }
        if (field?.type === "json") {
          hints.add("JSON");
        }
        if (field?.type === "yaml") {
          hints.add("YAML");
        }
        if (field && isFileFieldType(field.type)) {
          hints.add(messages?.operation.attachment ?? "attachment");
        }
        if (field?.type === "relation") {
          hints.add(messages?.operation.relation ?? "relation");
        }
        if (
          isListPayloadLongTextOmitted(value) ||
          (typeof value === "string" && value.length > 500)
        ) {
          hints.add(messages?.operation.longText ?? "long text");
        }
      }
    }
  }
  return Array.from(hints).slice(0, 2);
};

const isSameValue = (left: unknown, right: unknown): boolean =>
  stableStringify(left ?? null) === stableStringify(right ?? null);

/**
 * The names of the fields an update to one record really changes. An agent often sends the
 * whole record along, so what is in the payload says little. A list leaves long values out
 * on both sides; whether one of those differs is not known, and `isComplete` says so.
 */
export const getChangedFields = (
  changeRequest: ChangeRequestVO,
): { isComplete: boolean; names: string[] } => {
  const operation = changeRequest.primaryOperation;
  if (
    changeRequest.operationCount !== 1 ||
    operation?.operation !== "record_update" ||
    !operation.baseFields
  ) {
    return { isComplete: true, names: [] };
  }
  const { baseFields } = operation;
  const entries = Object.entries(operation.headCommit.payload);
  const isUnknown = (slug: string, value: unknown) =>
    isListPayloadOmitted(value) && isListPayloadOmitted(baseFields[slug]);
  return {
    isComplete: !entries.some(([slug, value]) => isUnknown(slug, value)),
    names: entries
      .filter(([slug, value]) => !isUnknown(slug, value) && !isSameValue(value, baseFields[slug]))
      .map(([slug]) => getFieldName(changeRequest, slug)),
  };
};

/**
 * Tells two change requests apart by what they would do, or null when a list left part of that
 * out: then they may only look the same. An agent whose write timed out sends it again, and
 * approving each copy makes the record as many times.
 */
export const getChangeRequestContentKey = (changeRequest: ChangeRequestVO): string | null => {
  const { base, operations, status, submittedBy } = changeRequest;
  if (operations.length === 0 || !hasEveryOperation(changeRequest)) return null;
  const changes = operations.map((operation) => ({
    filePath: operation.filePath,
    kind: operation.operation,
    message: operation.headCommit.message,
    payload: operation.headCommit.payload,
    target: operation.targetRecordId ?? operation.targetViewId ?? operation.nodeId,
  }));
  const hasOmitted = changes.some(({ payload }) =>
    Object.values(payload).some(isListPayloadOmitted),
  );
  return hasOmitted ? null : stableStringify({ base: base?.id, changes, status, submittedBy });
};

/** One entry per content, in the order they came; the copies go with the first of them. */
export const groupSameChangeRequests = (
  changeRequests: readonly ChangeRequestVO[],
): { copies: ChangeRequestVO[]; first: ChangeRequestVO }[] => {
  const groups = new Map<string, { copies: ChangeRequestVO[]; first: ChangeRequestVO }>();
  for (const changeRequest of changeRequests) {
    const key = getChangeRequestContentKey(changeRequest) ?? changeRequest.id;
    const group = groups.get(key);
    if (group) group.copies.push(changeRequest);
    else groups.set(key, { copies: [], first: changeRequest });
  }
  return [...groups.values()];
};

export const isDestructiveChangeRequest = ({ operations }: ChangeRequestVO) =>
  operations.some(({ operation }) => operation.endsWith("_delete"));

export const getChangeRequestBrief = (
  changeRequest: ChangeRequestVO,
  messages?: CoreI18nMessages,
) => {
  const scope = getChangeRequestScopeName(changeRequest, messages);
  const summary = getChangeRequestSummary(changeRequest, messages);
  const countLabel = getChangeRequestOperationLabel(changeRequest, messages);
  const risks = getChangeRequestRiskHints(changeRequest, messages);
  if (messages) {
    return risks.length > 0
      ? fmt(messages.operation.riskBrief, {
          countLabel,
          risks: risks.join(messages.operation.riskAnd),
          scope,
          summary,
        })
      : fmt(messages.operation.brief, { countLabel, scope, summary });
  }
  const riskText = risks.length > 0 ? ` Watch ${risks.join(" and ")} changes.` : "";
  return `${countLabel} in ${scope}: ${summary}.${riskText}`;
};

export const getChangeRequestReviewMessage = (
  changeRequest: ChangeRequestVO,
  messages?: CoreI18nMessages,
) => {
  if (changeRequest.status === "approved") {
    return messages?.review.approvedReadyToMerge ?? "Approved · ready to merge";
  }
  if (changeRequest.status === "changes_requested") {
    return messages?.review.changesRequestedAwaiting ?? "Changes requested · awaiting revision";
  }
  if (changeRequest.status === "rejected" || changeRequest.status === "abandoned") {
    return messages?.review.statusClosed ?? "Closed";
  }
  if (changeRequest.status === "merged") {
    return messages?.review.mergedIntoBase ?? "Merged into Base";
  }
  // `conflict` had no branch here, so it fell through to "Waiting for your
  // review" — which is the one thing a refused change request is NOT doing.
  // Pre-existing for field conflicts too; it just became impossible to miss
  // sitting next to a banner that says the merge was refused.
  if (changeRequest.status === "conflict") {
    return messages?.review.statusConflict ?? "Conflict · cannot merge";
  }
  return messages?.review.waitingForReview ?? "Waiting for your review";
};

const VIEW_UPDATE_CONTENT_KEYS = ["config", "description", "name", "type"] as const;

/**
 * The 0-based tab position a `view_update` moves its view to, when the update
 * is ONLY a move (dragging a view tab stores exactly `{ position }`). `null`
 * for any update that also edits the view, which still reads as an update.
 */
export const getViewMoveTargetPosition = (operation: OperationVO): number | null => {
  if (operation.operation !== "view_update") return null;
  const payload = operation.headCommit.payload;
  const position = payload.position;
  if (typeof position !== "number" || !Number.isFinite(position)) return null;
  const editsContent = VIEW_UPDATE_CONTENT_KEYS.some((key) => {
    if (payload[key] === undefined) return false;
    const before = operation.baseFields?.[key];
    return before === undefined || stableStringify(before) !== stableStringify(payload[key]);
  });
  return editsContent ? null : position;
};

const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
};

export const getOperationImpact = (operation: OperationVO, messages?: CoreI18nMessages) => {
  if (operation.operation === "record_create") {
    return messages?.operation.impactRecordCreate ?? "Adds a new record";
  }
  if (operation.operation === "record_update") {
    const id = shortIdentifier(operation.targetRecordId);
    return messages ? fmt(messages.operation.impactRecordUpdate, { id }) : `Updates ${id}`;
  }
  if (operation.operation === "record_delete") {
    const id = shortIdentifier(operation.targetRecordId);
    if (operation.deleteMode === "archive") {
      return messages ? fmt(messages.operation.impactRecordArchive, { id }) : `Archives ${id}`;
    }
    return messages ? fmt(messages.operation.impactRecordDelete, { id }) : `Deletes ${id}`;
  }
  if (operation.operation === "record_variant") {
    const id = shortIdentifier(operation.sourceRecordId);
    return messages ? fmt(messages.operation.impactRecordVariant, { id }) : `Variants ${id}`;
  }
  if (operation.operation.startsWith("record_layout_")) {
    return [
      getOperationLabel(operation, messages),
      getFieldString(operation.headCommit.payload, "name"),
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (operation.operation === "view_create") {
    return messages?.operation.impactViewCreate ?? "Adds a new view";
  }
  if (operation.operation === "view_update") {
    const id = shortIdentifier(operation.targetViewId ?? operation.mergedViewId);
    const movedTo = getViewMoveTargetPosition(operation);
    if (movedTo !== null) {
      // Stored 0-based; people count tabs from 1.
      const position = movedTo + 1;
      return messages
        ? fmt(messages.operation.impactViewMove, { id, position })
        : `Moves view ${id} to position ${position}`;
    }
    return messages ? fmt(messages.operation.impactViewUpdate, { id }) : `Updates view ${id}`;
  }
  if (operation.operation === "view_delete") {
    const id = shortIdentifier(operation.targetViewId ?? operation.mergedViewId);
    return messages ? fmt(messages.operation.impactViewDelete, { id }) : `Deletes view ${id}`;
  }
  if (operation.operation === "file_version_update") {
    const fileName = fieldValueToString(operation.headCommit.payload.fileName);
    if (fileName) {
      const label = getOperationLabel(operation, messages);
      return messages
        ? fmt(messages.operation.impactFile, { file: fileName, operation: label })
        : `${label} ${fileName}`;
    }
  }
  if (operation.operation.includes("_file_")) {
    const file = operation.filePath ?? "file";
    const label = getOperationLabel(operation, messages);
    return messages
      ? fmt(messages.operation.impactFile, { file, operation: label })
      : `${label} ${file}`;
  }
  if (operation.operation === "node_create") {
    const typeLabel = getNodeOperationTypeLabel(operation, messages) || "node";
    return messages
      ? fmt(messages.operation.impactNodeCreate, { nodeType: typeLabel })
      : `Creates ${typeLabel}`;
  }
  if (operation.operation.startsWith("node_")) {
    const id = shortIdentifier(operation.nodeId);
    const label = getOperationLabel(operation, messages);
    return messages
      ? fmt(messages.operation.impactNode, { id, operation: label })
      : `${label} ${id}`;
  }
  const label = getOperationLabel(operation, messages);
  // A change to the columns of a Base is on no node of its own.
  if (!operation.nodeId) return label;
  const id = shortIdentifier(operation.nodeId);
  return messages ? fmt(messages.operation.impactNode, { id, operation: label }) : `${label} ${id}`;
};

export const isDerivedFieldSlug = (name: string, slug: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "") === slug;

/** The people it already names: who sent it in, and who reviewed it. */
export const getPeopleOnChangeRequest = ({
  reviews,
  submittedBy,
  submittedByUser,
}: ChangeRequestVO) => [
  { id: submittedBy, user: submittedByUser },
  ...reviews.map((review) => ({ id: review.reviewerId, user: review.reviewer })),
];
