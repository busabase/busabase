import { useCoreI18n } from "../../../i18n";
import type { FormConfigurationIssue } from "../utils/field-support";

export function FormConfigurationNotice({ issues }: { issues: FormConfigurationIssue[] }) {
  const copy = useCoreI18n().form;
  if (issues.length === 0) return null;
  return (
    <div
      className="rounded-md border border-rejected/35 bg-rejected/17 px-3 py-2 text-rejected-strong text-sm dark:text-rejected-soft"
      data-form-configuration-issues=""
      role="alert"
    >
      {issues.map((issue) => (
        <p key={issue}>
          {issue === "required_whiteboard" ? copy.requiredWhiteboard : copy.whiteboardUnsupported}
        </p>
      ))}
    </div>
  );
}
