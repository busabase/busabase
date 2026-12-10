"use client";

import { useMutation } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { type FormVO, MAX_FORM_SUBMISSIONS } from "busabase-contract/types";
import { Button } from "kui/button";
import { Input } from "kui/input";
import { useId, useState } from "react";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";

interface SubmissionDraft {
  showSubmitAnother: boolean;
  limited: boolean;
  limit: string;
}

interface FormSubmissionSettingsProps {
  form: FormVO;
  orpc: BusabaseQueryUtils;
  onSaved: () => Promise<unknown>;
}

export function FormSubmissionSettings({ form, orpc, onSaved }: FormSubmissionSettingsProps) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const id = useId();
  const [draft, setDraft] = useState<SubmissionDraft | null>(null);
  const [limitTouched, setLimitTouched] = useState(false);
  const [refreshError, setRefreshError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const update = useMutation(orpc.forms.update.mutationOptions());
  const value = draft ?? {
    showSubmitAnother: form.share.showSubmitAnother ?? false,
    limited: form.share.submitLimit != null,
    limit: form.share.submitLimit?.toString() ?? "",
  };
  const limit = Number(value.limit);
  const validLimit =
    !value.limited ||
    (/^\d+$/.test(value.limit) &&
      Number.isSafeInteger(limit) &&
      limit > 0 &&
      limit <= MAX_FORM_SUBMISSIONS);
  const showLimitError = limitTouched && !validLimit;
  const limitFeedback = (
    showLimitError ? messages.form.submissionLimitInvalid : messages.form.submissionLimitRange
  ).replace("{max}", new Intl.NumberFormat(locale).format(MAX_FORM_SUBMISSIONS));
  const hasChanges =
    value.showSubmitAnother !== (form.share.showSubmitAnother ?? false) ||
    value.limited !== (form.share.submitLimit != null) ||
    (value.limited && limit !== form.share.submitLimit);
  const disabled = update.isPending || refreshing;
  const refresh = async () => {
    setRefreshError(null);
    setRefreshing(true);
    try {
      await onSaved();
      setDraft(null);
      setLimitTouched(false);
    } catch (error) {
      setRefreshError(error);
    } finally {
      setRefreshing(false);
    }
  };
  const save = async () => {
    if (!hasChanges || disabled) return;
    if (!validLimit) {
      setLimitTouched(true);
      return;
    }
    try {
      const { submitLimit: _previousLimit, ...share } = form.share;
      await update.mutateAsync({
        nodeId: form.nodeId,
        share: {
          ...share,
          showSubmitAnother: value.showSubmitAnother,
          ...(value.limited ? { submitLimit: limit } : {}),
        },
      });
      await refresh();
    } catch {
      // Keep the draft so a failed write can be retried.
    }
  };
  return (
    <form
      className="mx-auto max-w-2xl space-y-4 border-border/60 border-b pb-5"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 className="font-semibold text-base">{messages.form.submissionSettings}</h2>
      <div className="space-y-2">
        <label className="flex items-start gap-2 text-sm" htmlFor={`${id}-another`}>
          <input
            checked={value.showSubmitAnother}
            className="mt-1 accent-primary"
            disabled={disabled}
            id={`${id}-another`}
            onChange={(event) => setDraft({ ...value, showSubmitAnother: event.target.checked })}
            type="checkbox"
          />
          {messages.form.showSubmitAnother}
        </label>
        <p className="text-muted-foreground text-sm">{messages.form.showSubmitAnotherHint}</p>
      </div>
      <fieldset className="space-y-3" disabled={disabled}>
        <legend className="mb-2 font-medium text-sm">{messages.form.submissionLimit}</legend>
        <label className="flex items-center gap-2 text-sm" htmlFor={`${id}-unlimited`}>
          <input
            checked={!value.limited}
            className="accent-primary"
            id={`${id}-unlimited`}
            name={`${id}-limit-mode`}
            onChange={() => {
              setDraft({ ...value, limited: false });
              setLimitTouched(false);
            }}
            type="radio"
          />
          {messages.form.submissionsUnlimited}
        </label>
        <label className="flex items-center gap-2 text-sm" htmlFor={`${id}-limited`}>
          <input
            checked={value.limited}
            className="accent-primary"
            id={`${id}-limited`}
            name={`${id}-limit-mode`}
            onChange={() => {
              setDraft({ ...value, limited: true });
              setLimitTouched(false);
            }}
            type="radio"
          />
          {messages.form.submissionsLimited}
        </label>
        {value.limited ? (
          <div className="space-y-2">
            <label className="text-sm" htmlFor={`${id}-limit`}>
              {messages.form.submissionLimitCount}
            </label>
            <Input
              aria-describedby={`${id}-limit-feedback ${id}-limit-hint`}
              aria-invalid={showLimitError}
              className="max-w-48"
              id={`${id}-limit`}
              inputMode="numeric"
              onBlur={() => setLimitTouched(true)}
              onChange={(event) => setDraft({ ...value, limit: event.target.value })}
              value={value.limit}
            />
            <p
              className={
                showLimitError ? "text-destructive text-sm" : "text-muted-foreground text-sm"
              }
              id={`${id}-limit-feedback`}
              role={showLimitError ? "alert" : undefined}
            >
              {limitFeedback}
            </p>
          </div>
        ) : null}
        <p className="text-muted-foreground text-sm" id={`${id}-limit-hint`}>
          {messages.form.submissionLimitHint}
        </p>
        <p className="text-muted-foreground text-sm">
          {messages.form.submissionsReceived.replace(
            "{count}",
            new Intl.NumberFormat(locale).format(form.submissionCount),
          )}
        </p>
      </fieldset>
      {update.isError ? (
        <p className="text-destructive text-sm" role="alert">
          {presentCoreError(messages, locale, update.error, messages.form.submissionSettingsFailed)}
        </p>
      ) : null}
      {refreshError ? (
        <div className="space-y-2 text-destructive text-sm" role="alert">
          <p>{presentCoreError(messages, locale, refreshError, messages.inbox.loadFailedBody)}</p>
          <Button
            disabled={refreshing}
            onClick={() => void refresh()}
            type="button"
            variant="outline"
          >
            {messages.inbox.retry}
          </Button>
        </div>
      ) : null}
      <Button disabled={disabled || !hasChanges} type="submit">
        {disabled ? messages.form.setUpSaving : messages.form.saveSubmissionSettings}
      </Button>
    </form>
  );
}
