import type { BaseFieldVO } from "busabase-contract/types";
import { getMemberIds, isFileFieldType, isPeopleFieldType } from "busabase-core/base/field-types";
import { getRelationRecordIds } from "busabase-core/base/relation-record-ids";
import { getFieldChipEntries, getFieldPreviewText } from "busabase-core/dashboard/field";
import { gridGroupId } from "busabase-core/dashboard/view-grouping";
import { getAttachmentRefs } from "~/lib/attachment";

export interface BoardColumn {
  id: string;
  /** The choice id a card in this column holds; `null` for no value. */
  value: string | null;
  name: string;
  color?: string;
}

/** A board's columns: the field's choices in order, then the cards with no value. */
export const boardColumns = (stackField: BaseFieldVO, uncategorized: string): BoardColumn[] => [
  ...(stackField.options.choices ?? []).map((choice) => ({
    id: choice.id,
    value: choice.id,
    name: choice.name,
    ...(choice.color ? { color: choice.color } : {}),
  })),
  { id: gridGroupId(null), value: null, name: uncategorized },
];

/** Where a card can be moved. A required field cannot be emptied, so "no value" is not offered. */
export const moveTargets = (columns: BoardColumn[], stackField: BaseFieldVO): BoardColumn[] =>
  stackField.required ? columns.filter((column) => column.value !== null) : columns;

/**
 * Whether a card has something to show for a field. A card is scanned, not read:
 * an empty field takes no line, the same rule the web's board follows. A lookup
 * always shows, because it says "unavailable" rather than nothing.
 */
export const hasCardValue = (field: BaseFieldVO, value: unknown): boolean => {
  if (field.type === "lookup") return true;
  if (isFileFieldType(field.type)) return getAttachmentRefs(value).length > 0;
  if (field.type === "select" || field.type === "multiselect") {
    return getFieldChipEntries(field, value).length > 0;
  }
  if (field.type === "relation") return getRelationRecordIds(value).length > 0;
  if (isPeopleFieldType(field.type)) return getMemberIds(value).length > 0;
  const preview = getFieldPreviewText(field, value);
  return Boolean(preview) && preview !== "-";
};
