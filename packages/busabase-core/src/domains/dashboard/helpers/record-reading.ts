import {
  type BaseFieldVO,
  type BaseVO,
  canPinRecordLayoutField,
  type RecordLayoutConfigVO,
} from "busabase-contract/types";
import { getPrimaryField } from "../../base/utils/primary-field";

/** Resolve a saved layout against the live schema. Only the primary field belongs to the hero. */
export const recordReadingGroups = (
  base: Pick<BaseVO, "fields">,
  config?: RecordLayoutConfigVO,
) => {
  const primary = getPrimaryField(base);
  const fields = base.fields.filter((field) => field !== primary);

  // Consume each ID once, so deleted fields disappear and new fields remain discoverable.
  const remaining = new Map(fields.map((field) => [field.id, field]));
  const takeFields = (ids: string[]) => {
    const selected: BaseFieldVO[] = [];
    for (const id of ids) {
      const field = remaining.get(id);
      if (!field) continue;
      remaining.delete(id);
      selected.push(field);
    }
    return selected;
  };
  const pinned: BaseFieldVO[] = [];
  const unpinned: BaseFieldVO[] = [];
  for (const field of takeFields(config?.pinnedFieldIds ?? [])) {
    // A subsequent type conversion may require a full-width renderer.
    if (canPinRecordLayoutField(field.type)) pinned.push(field);
    else unpinned.push(field);
  }
  const sections = (config?.sections ?? []).map(({ title, collapsed, fieldIds }) => ({
    title,
    collapsed,
    fields: takeFields(fieldIds),
  }));
  if (unpinned.length) sections.unshift({ title: "", collapsed: false, fields: unpinned });
  // Unassigned fields always follow the authored layout in Base order, including blanks.
  if (remaining.size)
    sections.push({ title: "", collapsed: false, fields: [...remaining.values()] });
  return { pinned, sections: sections.filter((section) => section.fields.length > 0) };
};
