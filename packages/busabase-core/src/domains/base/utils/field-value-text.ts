import type { BaseFieldVO, RecordVO } from "busabase-contract/types";
import { isListPayloadOmitted } from "./list-payload-preview";

/** What a reader without the app sees in a cell. Names, never ids, download links or keys. */
type RecordContext = Pick<RecordVO, "computedFields" | "fieldUsers">;

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const choiceName = (field: BaseFieldVO, value: unknown): string =>
  field.options?.choices?.find((choice) => choice.id === value || choice.name === value)?.name ??
  String(value);

const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);

const plain = (value: unknown): string =>
  typeof value === "string"
    ? value
    : isObject(value) || Array.isArray(value)
      ? JSON.stringify(value)
      : String(value);

const isEmpty = (value: unknown) =>
  value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length);

/** One field of one record as plain text, `""` when it holds nothing a visitor may read. */
export const fieldValueText = (
  field: BaseFieldVO,
  value: unknown,
  record: RecordContext = {},
): string => {
  if (field.type === "lookup") {
    const computed = record.computedFields?.[field.slug];
    if (computed?.status !== "ready" || isEmpty(computed.value)) return "";
    const target = computed.targetField;
    const rolledUp = (field.options?.lookup?.rollup ?? "values") !== "values";
    return asList(computed.value)
      .map((entry) =>
        target && target.type !== "lookup" && !rolledUp
          ? fieldValueText(target, entry, record)
          : plain(entry),
      )
      .filter(Boolean)
      .join(", ");
  }
  if (isEmpty(value)) return "";
  if (isListPayloadOmitted(value)) return "(long value, open the record to read it)";

  switch (field.type) {
    case "select":
    case "multiselect":
      return asList(value)
        .map((entry) => choiceName(field, entry))
        .join(", ");
    case "member":
    case "created_by":
    case "updated_by":
      // Someone the reader may not know by name still did the work: say so, without the id.
      return asList(value)
        .map((id) => (typeof id === "string" && record.fieldUsers?.[id]?.name) || "(member)")
        .join(", ");
    case "appUser":
      return "(app user)";
    case "relation":
      return `${asList(value).length} linked`;
    case "attachment":
    case "drive":
    case "skill":
      return asList(value)
        .map((file) => (isObject(file) ? (file.path ?? file.fileName) : undefined))
        .filter((name): name is string => typeof name === "string")
        .join(", ");
    case "whiteboard":
      return "(whiteboard)";
    default:
      return plain(value);
  }
};
