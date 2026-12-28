import type { BaseFieldVO, ChangeRequestVO, OperationVO } from "busabase-contract/types";
import { iStringParse } from "openlib/i18n/i-string";
import type { CoreI18nMessages } from "../../../i18n/messages";
import { getFieldName } from "./field";
import { formatAttachmentSize } from "./format";

export interface FieldOrderDiffModel {
  afterIds: string[];
  afterPrimaryId: string | undefined;
  beforeIds: string[];
  beforePrimaryId: string | undefined;
  fieldsById: Map<string, BaseFieldVO>;
  movedIds: Set<string>;
  primaryChanged: boolean;
}

export const fieldOrderIds = (operation: OperationVO): string[] =>
  Array.isArray(operation.headCommit.payload.fieldIds)
    ? operation.headCommit.payload.fieldIds.filter(
        (value): value is string => typeof value === "string",
      )
    : [];

export const sortedBaseFields = (changeRequest: ChangeRequestVO) =>
  (changeRequest.base?.fields ?? []).slice().sort((left, right) => left.position - right.position);

export const isFieldReorderOperation = (operation: OperationVO) =>
  operation.operation === "base_reorder_fields";

/**
 * Ids that keep their relative order between `before` and `after` — i.e. ids
 * belonging to EVERY maximum-length common subsequence of the two id lists,
 * not merely some one of them. This distinction matters: a plain "pick one
 * longest common subsequence" reduction is ambiguous whenever two ids could
 * each occupy the same slot (e.g. a pairwise swap), and picking an arbitrary
 * one would arbitrarily call one of the pair "moved" and the other not. Since
 * both ids in that pair, or all in a promoted-to-front reordering, genuinely
 * moved relative to each other, only an id that is the UNIQUE candidate for
 * its slot in every maximum ordering-preserving subsequence is safe to call
 * "unmoved".
 *
 * Implemented as the standard "elements in every LIS" reduction: since a
 * reorder is a permutation of the same id set, a common subsequence of
 * `before`/`after` corresponds to an increasing subsequence (by `before`
 * index) of `after` mapped through `before`'s positions. For each position i
 * in that mapped sequence, L[i]/R[i] are the longest increasing subsequence
 * lengths ending/starting at i; i sits on some maximum subsequence iff
 * L[i] + R[i] - 1 equals the overall max, and — grouping those by L[i]
 * ("slot") — a slot with exactly one candidate is forced into every maximum
 * subsequence (so that id is stable/unmoved); a slot with 2+ candidates is
 * ambiguous, so every id in it is treated as moved.
 *
 * O(n^2) DP, fine for a Base's field count (tens, not thousands).
 */
export const idsInLongestCommonSubsequence = (before: string[], after: string[]): Set<string> => {
  const beforeIndexById = new Map(before.map((id, index) => [id, index]));
  const common = after
    .map((id) => ({ id, beforeIndex: beforeIndexById.get(id) }))
    .filter(
      (entry): entry is { id: string; beforeIndex: number } => entry.beforeIndex !== undefined,
    );

  const n = common.length;
  if (n === 0) return new Set();

  const longestEndingAt = new Array<number>(n).fill(1);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < i; j++) {
      if (
        common[j].beforeIndex < common[i].beforeIndex &&
        longestEndingAt[j] + 1 > longestEndingAt[i]
      ) {
        longestEndingAt[i] = longestEndingAt[j] + 1;
      }
    }
  }
  const longestStartingAt = new Array<number>(n).fill(1);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = i + 1; j < n; j++) {
      if (
        common[j].beforeIndex > common[i].beforeIndex &&
        longestStartingAt[j] + 1 > longestStartingAt[i]
      ) {
        longestStartingAt[i] = longestStartingAt[j] + 1;
      }
    }
  }
  const total = Math.max(...longestEndingAt);

  const candidatesBySlot = new Map<number, string[]>();
  for (let i = 0; i < n; i++) {
    if (longestEndingAt[i] + longestStartingAt[i] - 1 === total) {
      const slot = longestEndingAt[i];
      const bucket = candidatesBySlot.get(slot);
      if (bucket) bucket.push(common[i].id);
      else candidatesBySlot.set(slot, [common[i].id]);
    }
  }
  const stableIds = new Set<string>();
  for (const bucket of candidatesBySlot.values()) {
    if (bucket.length === 1) stableIds.add(bucket[0]);
  }
  return stableIds;
};

export const getFieldOrderDiffModel = (
  changeRequest: ChangeRequestVO,
  operation: OperationVO,
): FieldOrderDiffModel => {
  const beforeFields = sortedBaseFields(changeRequest);
  const beforeIds = beforeFields.map((field) => field.id);
  const afterIds = fieldOrderIds(operation);
  const fieldsById = new Map(beforeFields.map((field) => [field.id, field]));
  const stableIds = idsInLongestCommonSubsequence(beforeIds, afterIds);
  const movedIds = new Set(afterIds.filter((id) => !stableIds.has(id)));

  const beforePrimaryId = beforeIds[0];
  const afterPrimaryId = afterIds[0];

  return {
    afterIds,
    afterPrimaryId,
    beforeIds,
    beforePrimaryId,
    fieldsById,
    movedIds,
    primaryChanged: Boolean(
      beforePrimaryId && afterPrimaryId && beforePrimaryId !== afterPrimaryId,
    ),
  };
};

// ============================================================================
// Field-level before → after extraction. Pure and isomorphic on purpose: the
// review UI renders it (`components/operation-diff.tsx`) and the server's
// record revert (`base/logic/record-revert.ts`) inverts it, so both read a
// Change Request's stored change through this one function.
// ============================================================================

export const stableStringify = (value: unknown): string => {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
};

export const valuesEqual = (left: unknown, right: unknown) =>
  stableStringify(left) === stableStringify(right);

export type FieldChangeStatus = "added" | "changed";

export const isViewOperation = (operation: Pick<OperationVO, "operation">) =>
  operation.operation.startsWith("view_");

const isNodeOperation = (operation: Pick<OperationVO, "operation">) =>
  operation.operation.startsWith("node_");

/** How a structure change is addressed and stored. The title already says what it does. */
const NODE_BOOKKEEPING: ReadonlySet<string> = new Set([
  "kind",
  "nodeId",
  "nodeType",
  "ref",
  "parentNodeRef",
  "position",
  "mergeMode",
  "defaultView",
]);

const isEmpty = (value: unknown) =>
  value === "" || (typeof value === "object" && value !== null && Object.keys(value).length === 0);

const isInternalNodeMetadata = (
  { operation }: Pick<OperationVO, "operation">,
  slug: string,
  value: unknown,
) =>
  operation.startsWith("node_") &&
  (NODE_BOOKKEEPING.has(slug) ||
    (operation === "node_create" &&
      (slug === "slug" || slug === "parentNodeId" || isEmpty(value))));

/** Merge guards belong to the commit, not to the author's editable field settings. */
export const isInternalFormulaMetadata = (
  operation: Pick<OperationVO, "operation">,
  slug: string,
) =>
  (operation.operation === "base_add_field" || operation.operation === "base_update_field") &&
  (slug === "formulaDependencies" || slug === "formulaBaseExpression");

/** The source-view identity is routing intent, not an editable field setting. */
const isInternalFieldOrigin = (operation: Pick<OperationVO, "operation">, slug: string) =>
  operation.operation === "base_add_field" && slug === "originViewId";

/** Review the resulting configuration, not the bookkeeping used to merge it safely. */
const isInternalViewConfigMetadata = (operation: Pick<OperationVO, "operation">, slug: string) =>
  operation.operation === "view_update" && (slug === "configPatch" || slug === "configBase");

/**
 * A file version's review shows the file it changes to — name, size, type. The
 * Asset id and the replaced file's snapshot (which is the "before" side, via
 * `baseFields`) are bookkeeping, not values a reviewer reads.
 */
const isInternalFileVersionMetadata = (operation: Pick<OperationVO, "operation">, slug: string) =>
  operation.operation === "file_version_update" && (slug === "assetId" || slug === "previous");

export interface OperationFieldValueChange {
  slug: string;
  beforeValue: unknown;
  afterValue: unknown;
  status: FieldChangeStatus;
}

/**
 * The keys an operation actually changed, as stored values: `baseFields` is the
 * canonical prior state (null for creations) and `headCommit.payload` the
 * result. Only keys whose value differs are returned; a key with no prior value
 * is `added` (its `beforeValue` is `undefined`).
 */
export const extractOperationFieldChanges = (
  operation: Pick<OperationVO, "operation" | "baseFields"> & {
    headCommit: Pick<OperationVO["headCommit"], "payload">;
  },
): OperationFieldValueChange[] => {
  const before = operation.baseFields;
  return Object.entries(operation.headCommit.payload)
    .filter(
      ([slug, value]) =>
        value !== undefined &&
        !isInternalFormulaMetadata(operation, slug) &&
        !isInternalFieldOrigin(operation, slug) &&
        !isInternalViewConfigMetadata(operation, slug) &&
        !isInternalFileVersionMetadata(operation, slug) &&
        !isInternalNodeMetadata(operation, slug, value),
    )
    .map(([slug, afterValue]): OperationFieldValueChange => {
      const hasBefore = before != null && slug in before && before[slug] !== undefined;
      return {
        slug,
        beforeValue: hasBefore ? before[slug] : undefined,
        afterValue,
        status: hasBefore ? "changed" : "added",
      };
    })
    .filter(
      (change) => change.status === "added" || !valuesEqual(change.beforeValue, change.afterValue),
    );
};

/** The columns of a new Base and the files of a new Skill, by the names people know. */
const nodePartText = (slug: string, value: unknown) => {
  if (!Array.isArray(value)) return value;
  if (slug === "fields") return value.map(({ name }) => iStringParse(name)).join(", ");
  if (slug === "initialFiles") return value.map(({ path }) => path).join("\n");
  return value;
};

export interface OperationFieldChange extends OperationFieldValueChange {
  label: string;
}

export const getOperationFieldLabel = (
  changeRequest: ChangeRequestVO,
  operation: OperationVO,
  slug: string,
  messages?: CoreI18nMessages,
) => {
  if (operation.operation === "file_version_update") {
    if (slug === "fileName") return messages?.operationDiff.fileName ?? "File";
    if (slug === "size") return messages?.operationDiff.fileSize ?? "Size";
    if (slug === "mimeType") return messages?.operationDiff.fileType ?? "File type";
  }
  if (operation.operation === "doc_update" && slug === "body") {
    return messages?.operationDiff.text ?? "Text";
  }
  if (isNodeOperation(operation)) {
    if (slug === "name") return messages?.operationDiff.name ?? "Name";
    if (slug === "description") return messages?.operationDiff.description ?? "Description";
    if (slug === "body") return messages?.operationDiff.text ?? "Text";
    if (slug === "fields") return messages?.operationDiff.allFields ?? "Fields";
    if (slug === "initialFiles") return messages?.operationDiff.fileName ?? "File";
  }
  if (isViewOperation(operation)) {
    if (slug === "name") return messages?.operationDiff.name ?? "Name";
    if (slug === "config") return messages?.operationDiff.configuration ?? "Configuration";
    if (slug === "description") return messages?.operationDiff.description ?? "Description";
    if (slug === "position") return messages?.operationDiff.position ?? "Position";
  }
  return getFieldName(changeRequest, slug);
};

export const getOperationFieldChanges = (
  changeRequest: ChangeRequestVO,
  operation: OperationVO,
  messages?: CoreI18nMessages,
): OperationFieldChange[] => {
  // A view's tab position is stored 0-based; people count tabs from 1.
  const display = (slug: string, value: unknown) =>
    isViewOperation(operation) && slug === "position" && typeof value === "number"
      ? value + 1
      : operation.operation === "file_version_update" &&
          slug === "size" &&
          typeof value === "number"
        ? formatAttachmentSize(value)
        : isNodeOperation(operation)
          ? nodePartText(slug, value)
          : value;
  return extractOperationFieldChanges(operation).map(
    (change): OperationFieldChange => ({
      ...change,
      label: getOperationFieldLabel(changeRequest, operation, change.slug, messages),
      beforeValue:
        change.beforeValue === undefined ? undefined : display(change.slug, change.beforeValue),
      afterValue: display(change.slug, change.afterValue),
    }),
  );
};
