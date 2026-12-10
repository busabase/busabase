"use client";

import { useMutation } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { FormVO } from "busabase-contract/types";
import { Button } from "kui/button";
import { Input } from "kui/input";
import { useId, useState } from "react";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";

interface FormDetailsDraft {
  name: string;
  description: string;
}

interface FormDetailsFieldsProps {
  disabled?: boolean;
  value: FormDetailsDraft;
  onChange: (value: FormDetailsDraft) => void;
}

/** These are the existing Form name and description, not a second public title. */
export function FormDetailsFields({ disabled, value, onChange }: FormDetailsFieldsProps) {
  const messages = useCoreI18n();
  const id = useId();
  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <label className="font-medium text-sm" htmlFor={`${id}-name`}>
          {messages.form.title}
        </label>
        <Input
          id={`${id}-name`}
          required
          disabled={disabled}
          value={value.name}
          onChange={(event) => onChange({ ...value, name: event.target.value })}
        />
      </div>
      <div className="space-y-2">
        <label className="font-medium text-sm" htmlFor={`${id}-description`}>
          {messages.form.description}
        </label>
        <textarea
          id={`${id}-description`}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          rows={3}
          disabled={disabled}
          value={value.description}
          onChange={(event) => onChange({ ...value, description: event.target.value })}
        />
      </div>
    </div>
  );
}

interface FormDetailsSettingsProps {
  form: FormVO;
  orpc: BusabaseQueryUtils;
  onSaved: () => Promise<unknown>;
}

export function FormDetailsSettings({ form, orpc, onSaved }: FormDetailsSettingsProps) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  // Untouched values always follow the latest server result.
  const [draft, setDraft] = useState<FormDetailsDraft | null>(null);
  const [refreshError, setRefreshError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const update = useMutation(orpc.forms.update.mutationOptions());
  const value = draft ?? { name: form.name, description: form.description };
  // Trim the required title; preserve intentional whitespace in the multiline description.
  const hasChanges = value.name.trim() !== form.name || value.description !== form.description;
  const refresh = async () => {
    setRefreshError(null);
    setRefreshing(true);
    try {
      await onSaved();
      setDraft(null);
    } catch (error) {
      setRefreshError(error);
    } finally {
      setRefreshing(false);
    }
  };
  const save = async () => {
    if (!value.name.trim() || !hasChanges || update.isPending || refreshing) return;
    try {
      await update.mutateAsync({
        nodeId: form.nodeId,
        name: value.name.trim(),
        description: value.description,
      });
      await refresh();
    } catch {
      // A failed save keeps the draft available for retry.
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
      <p className="text-muted-foreground text-sm">{messages.form.detailsHint}</p>
      <FormDetailsFields
        disabled={update.isPending || refreshing}
        onChange={setDraft}
        value={value}
      />
      {update.isError ? (
        <p className="text-destructive text-sm" role="alert">
          {presentCoreError(messages, locale, update.error, messages.form.detailsSaveFailed)}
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
      <Button
        disabled={update.isPending || refreshing || !hasChanges || !value.name.trim()}
        type="submit"
      >
        {update.isPending || refreshing ? messages.form.setUpSaving : messages.form.saveDetails}
      </Button>
    </form>
  );
}
