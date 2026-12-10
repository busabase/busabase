"use client";

import { useId } from "react";
import { useCoreI18n } from "../../../i18n";

interface FormPublicSubmissionModeSettingsProps {
  disabled: boolean;
  error: string | null;
  saving: boolean;
  value: "direct" | "review";
  onChange: (value: "direct" | "review") => void;
}

/** The public Form policy is independent of sign-in and member permissions. */
export function FormPublicSubmissionModeSettings({
  disabled,
  error,
  saving,
  value,
  onChange,
}: FormPublicSubmissionModeSettingsProps) {
  const id = useId();
  const t = useCoreI18n().share;
  return (
    <fieldset
      aria-busy={saving}
      aria-describedby={`${id}-scope${error ? ` ${id}-error` : ""}`}
      className="space-y-3"
      data-testid="form-public-submission-mode"
      disabled={disabled}
    >
      <legend className="mb-2 font-medium text-sm">{t.submissionModeLabel}</legend>
      {(["direct", "review"] as const).map((mode) => (
        <label className="flex items-start gap-2 text-sm" htmlFor={`${id}-${mode}`} key={mode}>
          <input
            aria-describedby={`${id}-${mode}-hint`}
            checked={value === mode}
            className="mt-1 accent-primary"
            data-testid={`form-submission-mode-${mode}`}
            id={`${id}-${mode}`}
            name={`${id}-mode`}
            onChange={() => onChange(mode)}
            type="radio"
            value={mode}
          />
          <span className="flex flex-col gap-1">
            <span className="font-medium">
              {mode === "direct" ? t.submissionModeDirect : t.submissionModeReview}
            </span>
            <span className="text-muted-foreground text-xs" id={`${id}-${mode}-hint`}>
              {mode === "direct" ? t.submissionModeDirectHint : t.submissionModeReviewHint}
            </span>
          </span>
        </label>
      ))}
      <p className="text-muted-foreground text-xs" id={`${id}-scope`}>
        {t.submissionModeScope}
      </p>
      {saving ? (
        <p className="text-muted-foreground text-xs" role="status">
          {t.submissionModeSaving}
        </p>
      ) : null}
      {error ? (
        <p className="text-destructive text-sm" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
