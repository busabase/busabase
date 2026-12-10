import type { FieldType, FormFieldBindingVO } from "busabase-contract/types";
import { isHiddenOnCreate } from "../../base/field-types";

/** Form support is intentionally narrower than the Base record editor. */
export const isSupportedFormFieldType = (type: FieldType) =>
  !isHiddenOnCreate(type) && type !== "whiteboard";

export type FormConfigurationIssue = "whiteboard_binding" | "required_whiteboard";

export const getFormConfigurationIssues = (
  fields: ReadonlyArray<{ slug: string; type: FieldType; required?: boolean }>,
  bindings: ReadonlyArray<Pick<FormFieldBindingVO, "fieldSlug">>,
): FormConfigurationIssue[] => {
  const boundSlugs = new Set(bindings.map((binding) => binding.fieldSlug));
  const issues: FormConfigurationIssue[] = [];
  if (fields.some((field) => field.type === "whiteboard" && boundSlugs.has(field.slug))) {
    issues.push("whiteboard_binding");
  }
  if (fields.some((field) => field.type === "whiteboard" && field.required)) {
    issues.push("required_whiteboard");
  }
  return issues;
};
