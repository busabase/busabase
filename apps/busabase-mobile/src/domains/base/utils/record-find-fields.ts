import { getRecordFindFieldSupport } from "busabase-contract/domains/base/contract/record-find";
import {
  type BaseFieldVO,
  getVisibleViewFieldSlugs,
  type ViewConfigVO,
} from "busabase-contract/types";

export interface RecordFindFieldChoice {
  field: BaseFieldVO;
  /** Not among the fields this view shows — only searched when picked here. */
  hidden: boolean;
}

/**
 * The fields a person can narrow a find to, in Base order: everything find
 * supports, marking the ones the view hides (same rule as the web's menu).
 */
export const recordFindFieldChoices = (
  fields: readonly BaseFieldVO[],
  viewConfig?: ViewConfigVO | null,
): RecordFindFieldChoice[] => {
  const shown = viewConfig ? new Set(getVisibleViewFieldSlugs(viewConfig, fields)) : null;
  return [...fields]
    .sort((left, right) => left.position - right.position)
    .filter((field) => getRecordFindFieldSupport(field).supported)
    .map((field) => ({ field, hidden: shown ? !shown.has(field.slug) : false }));
};

/** The server names why it refused a find; say it the way the web does. */
export const recordFindErrorKey = (
  error: unknown,
): "removed" | "relationTitle" | "unsupported" | null => {
  if (!error || typeof error !== "object") return null;
  const reason = (error as { data?: { reason?: unknown } }).data?.reason;
  if (reason === "unknown_find_field") return "removed";
  if (reason === "unsupported_find_relation_title") return "relationTitle";
  if (reason === "unsupported_find_field") return "unsupported";
  return null;
};
