import type { BaseFieldVO, RecordVO } from "busabase-contract/types";
import { ChevronDown, LoaderCircle, X } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { fmt, useCoreI18n, useCoreLocale, useIString } from "../../../i18n";
import { choiceFieldMessages } from "../../../i18n/choice-field";
import { presentCoreError } from "../../../i18n/localize-error";
import { getChoiceRawValues, getFieldChipEntries } from "../helpers/field";
import { canEditCellValueInline, isSameInlineCellValue } from "../helpers/inline-cell-edit";
import { ChoicePicker } from "./choice-field";
import { FieldBadge } from "./field-preview";

export type RecordChoiceUpdate = (
  record: RecordVO,
  fieldSlug: string,
  value: unknown,
  options: { baseCommitId: string; mergeImmediately: boolean },
) => Promise<{ materialized: boolean; headCommitId?: string }>;

export const canEditRecordChoice = (record: RecordVO, field: BaseFieldVO) =>
  record.status === "active" &&
  (field.type === "select" || field.type === "multiselect") &&
  canEditCellValueInline(field, record.headCommit.payload[field.slug]);

interface ChoiceEdit {
  record: RecordVO;
  baseCommitId: string;
  original: unknown;
  value: unknown;
}

interface RecordChoiceFieldProps {
  canMerge: boolean;
  field: BaseFieldVO;
  record: RecordVO;
  primaryValueId?: string;
  onUpdateRecordCell: RecordChoiceUpdate;
}

export function RecordChoiceField({
  canMerge,
  field,
  record,
  primaryValueId,
  onUpdateRecordCell,
}: RecordChoiceFieldProps) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const copy = choiceFieldMessages[locale];
  const resolveIString = useIString();
  const fieldName = resolveIString(field.name);
  const inputId = useId();
  const selectionId = primaryValueId ?? `${inputId}-selection`;
  const multiple = field.type === "multiselect";
  // Keep the version the user opened, even if a background refresh arrives mid-edit.
  const [edit, setEdit] = useState<ChoiceEdit | null>(null);
  const [saving, setSaving] = useState(false);
  // The dashboard refreshes in the background. A second edit can follow the
  // head returned by our last save before the refreshed record arrives.
  const [preview, setPreview] = useState<{
    sourceCommitId: string;
    headCommitId: string;
    value: unknown;
  } | null>(null);
  const current = preview?.sourceCommitId === record.headCommitId ? preview : null;
  const value = current ? current.value : record.headCommit.payload[field.slug];
  const selection = edit ? edit.value : value;
  const chips = getFieldChipEntries(field, selection);
  const placeholder = multiple ? copy.selectMultiple : copy.select;

  const save = async (next: unknown) => {
    if (!edit || saving) return;
    setEdit(null);
    const { original, baseCommitId } = edit;
    if (isSameInlineCellValue(field, original, next)) return;
    setSaving(true);
    const change = {
      sourceCommitId: edit.record.headCommitId,
      headCommitId: baseCommitId,
      value: next,
    };
    if (canMerge) setPreview(change);
    try {
      const result = await onUpdateRecordCell(edit.record, field.slug, next, {
        baseCommitId,
        mergeImmediately: canMerge,
      });
      setPreview(
        result.materialized
          ? { ...change, headCommitId: result.headCommitId ?? baseCommitId }
          : current,
      );
      toast.success(
        result.materialized
          ? messages.nodeSettings.saved
          : messages.nodeSettings.changeRequestSubmitted,
      );
    } catch (error) {
      setPreview(current);
      toast.error(
        presentCoreError(messages, locale, error, messages.recordView.failedSaveChangeRequest),
      );
    } finally {
      setSaving(false);
    }
  };

  const trigger = (
    <button
      type="button"
      aria-label={fieldName}
      aria-describedby={selectionId}
      aria-busy={saving}
      data-record-editing={!!edit || saving || undefined}
      className="inline-flex min-h-7 max-w-full items-center gap-1 rounded text-left align-middle hover:bg-accent focus-visible:outline-primary disabled:cursor-wait max-sm:min-h-11"
      disabled={saving}
    >
      <span id={selectionId} className="flex min-w-0 flex-wrap items-center gap-1.5">
        {chips.length === 0 ? (
          <span className="text-muted-foreground">{placeholder}</span>
        ) : primaryValueId ? (
          chips.map((chip) => chip.label).join(", ")
        ) : (
          chips.map((chip, index) => <FieldBadge key={`${chip.label}:${index}`} chip={chip} />)
        )}
      </span>
      {saving ? (
        <LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin text-muted-foreground" />
      ) : (
        <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      )}
    </button>
  );

  return (
    <ChoicePicker
      field={field}
      fieldName={fieldName}
      inputId={inputId}
      trigger={trigger}
      value={selection}
      allowEmpty={!field.required}
      showDesktopDone={multiple}
      open={!!edit}
      onOpenChange={(open) => {
        if (open) {
          setEdit({
            record,
            baseCommitId: current?.headCommitId ?? record.headCommitId,
            original: value,
            value,
          });
        } else if (multiple && edit) {
          void save(edit.value);
        } else {
          setEdit(null);
        }
      }}
      onCancel={() => setEdit(null)}
      onChange={(next) => {
        if (multiple && edit) setEdit({ ...edit, value: next });
        else void save(next);
      }}
    >
      {multiple && edit && chips.length > 0 ? (
        <div className="flex max-h-28 flex-wrap gap-1 overflow-y-auto border-b p-2">
          {chips.map((chip, index) => (
            <span
              key={`${chip.label}:${index}`}
              className="inline-flex min-w-0 max-w-full items-center gap-1"
            >
              <FieldBadge chip={chip} />
              {field.required && chips.length === 1 ? null : (
                <button
                  aria-label={fmt(copy.remove, { name: chip.label })}
                  className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent focus-visible:outline-primary max-sm:size-11"
                  onClick={() => {
                    const next = getChoiceRawValues(edit.value).filter((_, i) => i !== index);
                    setEdit({ ...edit, value: next });
                  }}
                  type="button"
                >
                  <X aria-hidden className="size-3.5" />
                </button>
              )}
            </span>
          ))}
        </div>
      ) : null}
    </ChoicePicker>
  );
}
