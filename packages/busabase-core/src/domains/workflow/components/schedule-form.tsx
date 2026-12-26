"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { ScheduleVO } from "busabase-contract/domains/workflow/schedules";
import { Button } from "kui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "kui/dialog";
import { Input } from "kui/input";
import { Bot, Braces, Webhook } from "lucide-react";
import { type FormEvent, useId, useMemo, useState } from "react";
import { fmt, useCoreI18n, useCoreLocale, useIString } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import {
  createScheduleInputFromDraft,
  type ScheduleActionKind,
  type ScheduleFormDraft,
  scheduleFormProblem,
  updateScheduleInputFromDraft,
} from "../utils/schedule-view";
import { WorkflowAgentStepSettings } from "./workflow-agent-step-settings";
import { WorkflowFunctionRunIn } from "./workflow-function-run-in";
import { WorkflowScheduleSettings } from "./workflow-schedule-settings";
import { WorkflowSecretNames } from "./workflow-secret-names";
import {
  WORKFLOW_HINT_CLASS,
  WORKFLOW_SELECT_CLASS,
  WorkflowCodeField,
  WorkflowRequestFields,
} from "./workflow-step-fields";
import { WorkflowTriggerBasePicker } from "./workflow-trigger-base-picker";
import { WorkflowWebhookHeaders } from "./workflow-webhook-headers";

const SECTION_CLASS = "grid gap-3 border-border/60 border-t pt-4";

/** Field types an answer or a title can be written into as text. */
const TEXT_FIELD_TYPES = new Set(["text", "longtext", "markdown", "html"]);

const CODE_EXAMPLES = {
  javascript: `const res = await fetch("https://example.com/api/report");
return { ok: res.ok, report: await res.text() };`,
  python: `import urllib.request

with urllib.request.urlopen("https://example.com/api/report") as res:
    return {"status": res.status, "report": res.read().decode()}`,
};

interface Props {
  orpc: BusabaseQueryUtils;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Leave the form for the workflow's canvas, to add steps the form cannot show. */
  onOpenCanvas: (workflowNodeId: string) => void;
  /** The schedule being changed; absent to create one. */
  schedule?: ScheduleVO | null;
  /** The form's starting values (see `defaultScheduleDraft` / `scheduleDraftFromVO`). */
  initialDraft: ScheduleFormDraft;
}

interface FolderOption {
  id: string;
  label: string;
}

/**
 * Create or change a one-step schedule: when it runs and what it does (ask an
 * agent, run code, or call a URL). Saving turns it on, acting as the person who
 * saved it. The server's answer is shown as it is: a schedule extended on its
 * canvas (409), a save that went to review, or an agent that is not available.
 */
export function ScheduleFormDialog({
  orpc,
  open,
  onOpenChange,
  onOpenCanvas,
  schedule,
  initialDraft,
}: Props) {
  const messages = useCoreI18n();
  const copy = messages.schedules;
  const locale = useCoreLocale();
  const text = useIString();
  const id = useId();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<ScheduleFormDraft>(initialDraft);
  const [attempted, setAttempted] = useState(false);
  const editing = Boolean(schedule);
  // Leaving for the canvas would drop what was typed here, so it waits for a save.
  const changed = JSON.stringify(draft) !== JSON.stringify(initialDraft);
  const set = (patch: Partial<ScheduleFormDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));

  const foldersQuery = useQuery({
    ...orpc.nodes.list.queryOptions({ input: { types: ["folder"] } }),
    enabled: open && !editing,
  });
  const folderOptions = useMemo<FolderOption[]>(() => {
    const folders = foldersQuery.data ?? [];
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    const pathOf = (folderId: string): string => {
      const names: string[] = [];
      let current = byId.get(folderId);
      // Bounded: a cycle in a stale list must not hang the dialog.
      for (let depth = 0; current && depth < 20; depth += 1) {
        names.unshift(current.name);
        current = current.parentId ? byId.get(current.parentId) : undefined;
      }
      return names.join(" / ");
    };
    return folders
      .map((folder) => ({ id: folder.id, label: pathOf(folder.id) }))
      .sort((a, b) => a.label.localeCompare(b.label, locale));
  }, [foldersQuery.data, locale]);

  const basesQuery = useQuery({
    ...orpc.bases.list.queryOptions({ input: {} }),
    enabled: open && draft.kind === "agent" && draft.saveResultOn,
  });
  const resultFields = (
    basesQuery.data?.find((base) => base.id === draft.saveResult.baseId)?.fields ?? []
  ).filter((field) => TEXT_FIELD_TYPES.has(field.type));

  const onSuccess = (saved: ScheduleVO) => {
    void queryClient.invalidateQueries({ queryKey: orpc.schedules.key() });
    // It is also a workflow node: the sidebar lists it by name, and its canvas may be cached.
    void queryClient.invalidateQueries({ queryKey: orpc.nodes.key() });
    void queryClient.invalidateQueries({
      predicate: (query) => JSON.stringify(query.queryKey).includes(saved.workflowNodeId),
    });
    onOpenChange(false);
  };
  const createMutation = useMutation({
    ...orpc.schedules.create.mutationOptions(),
    onSuccess,
  });
  const updateMutation = useMutation({
    ...orpc.schedules.update.mutationOptions(),
    onSuccess,
  });
  // The steps the server adds around this one are named in the reader's language.
  const stepLabels = {
    trigger: copy.stepLabelTrigger,
    save: copy.stepLabelSave,
    end: copy.stepLabelEnd,
  };
  const saving = createMutation.isPending || updateMutation.isPending;
  const saveError = createMutation.error ?? updateMutation.error;
  const problem = scheduleFormProblem(draft);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setAttempted(true);
    if (problem || saving) return;
    if (schedule) {
      updateMutation.mutate({
        ...updateScheduleInputFromDraft(schedule.workflowNodeId, draft),
        stepLabels,
      });
    } else {
      createMutation.mutate({ ...createScheduleInputFromDraft(draft), stepLabels });
    }
  };

  const kinds: { value: ScheduleActionKind; label: string; icon: typeof Bot }[] = [
    { value: "agent", label: copy.kindAgent, icon: Bot },
    { value: "function", label: copy.kindCode, icon: Braces },
    { value: "webhook", label: copy.kindCall, icon: Webhook },
  ];

  const chooseResultBase = (baseId: string) => {
    const fields = (basesQuery.data?.find((base) => base.id === baseId)?.fields ?? []).filter(
      (field) => TEXT_FIELD_TYPES.has(field.type),
    );
    const title = fields.find((field) => field.type === "text") ?? fields[0];
    const reply =
      fields.find(
        (field) =>
          field.slug !== title?.slug && (field.type === "markdown" || field.type === "longtext"),
      ) ?? fields.find((field) => field.slug !== title?.slug);
    set({
      saveResult: { baseId, titleField: title?.slug ?? "", replyField: reply?.slug ?? "" },
    });
  };

  return (
    <Dialog onOpenChange={(next) => (saving ? undefined : onOpenChange(next))} open={open}>
      <DialogContent className="max-h-[90vh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto">
        {/* Shared pickers (base, frequency, runtime) size selects to their longest
            option; inside this dialog every select fills the column instead. */}
        <form
          className="grid min-w-0 gap-4 [&_select]:w-full [&_select]:min-w-0"
          data-schedule-form=""
          noValidate
          onSubmit={submit}
        >
          <DialogHeader>
            <DialogTitle>{editing ? copy.formEditTitle : copy.formCreateTitle}</DialogTitle>
            <DialogDescription>{copy.formDescription}</DialogDescription>
          </DialogHeader>

          <label className="grid gap-1.5 text-muted-foreground text-xs" htmlFor={`${id}-name`}>
            {copy.name}
            <Input
              autoFocus
              data-schedule-name=""
              id={`${id}-name`}
              maxLength={120}
              onChange={(event) => set({ name: event.target.value })}
              placeholder={copy.namePlaceholder}
              value={draft.name}
            />
          </label>

          {editing ? (
            <p className="text-muted-foreground text-xs" data-schedule-folder-readonly="">
              {copy.folder}:{" "}
              <span className="text-foreground">{schedule?.parentName ?? copy.rootFolder}</span>
            </p>
          ) : (
            <label className="grid gap-1.5 text-muted-foreground text-xs" htmlFor={`${id}-folder`}>
              {copy.folder}
              <select
                className={WORKFLOW_SELECT_CLASS}
                data-schedule-folder=""
                id={`${id}-folder`}
                onChange={(event) => set({ parentNodeId: event.target.value })}
                value={draft.parentNodeId}
              >
                <option value="">{copy.rootFolder}</option>
                {folderOptions.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.label}
                  </option>
                ))}
                {draft.parentNodeId &&
                foldersQuery.isSuccess &&
                !folderOptions.some((folder) => folder.id === draft.parentNodeId) ? (
                  <option value={draft.parentNodeId}>{draft.parentNodeId}</option>
                ) : null}
              </select>
            </label>
          )}

          <section className={SECTION_CLASS} aria-labelledby={`${id}-when`}>
            <h3 className="font-medium text-foreground text-sm" id={`${id}-when`}>
              {copy.when}
            </h3>
            <WorkflowScheduleSettings
              armed
              onChange={(next) => set({ schedule: next })}
              value={draft.schedule}
            />
          </section>

          <section className={SECTION_CLASS} aria-labelledby={`${id}-what`}>
            <h3 className="font-medium text-foreground text-sm" id={`${id}-what`}>
              {copy.what}
            </h3>
            <fieldset className="grid gap-2 sm:grid-cols-3" data-schedule-kind="">
              <legend className="sr-only">{copy.what}</legend>
              {kinds.map((kind) => {
                const Icon = kind.icon;
                const checked = draft.kind === kind.value;
                return (
                  <label
                    className={`flex cursor-pointer items-center gap-2 border px-3 py-2 text-sm transition-colors ${
                      checked
                        ? "border-primary bg-primary/5 text-foreground"
                        : "border-border text-muted-foreground hover:bg-muted/40"
                    }`}
                    key={kind.value}
                  >
                    <input
                      checked={checked}
                      className="sr-only"
                      data-schedule-kind-option={kind.value}
                      name={`${id}-kind`}
                      onChange={() => set({ kind: kind.value })}
                      type="radio"
                      value={kind.value}
                    />
                    <Icon aria-hidden="true" className="size-4 shrink-0" />
                    <span className="min-w-0">{kind.label}</span>
                  </label>
                );
              })}
            </fieldset>

            {draft.kind === "agent" ? (
              <>
                <WorkflowAgentStepSettings
                  onChange={(patch) =>
                    setDraft((current) => ({ ...current, agent: { ...current.agent, ...patch } }))
                  }
                  orpc={orpc}
                  value={draft.agent}
                />
                <div className="grid gap-3" data-schedule-save-result="">
                  <label className="flex items-start gap-2 text-foreground text-sm">
                    <input
                      checked={draft.saveResultOn}
                      className="mt-1"
                      data-schedule-save-result-toggle=""
                      onChange={(event) => set({ saveResultOn: event.target.checked })}
                      type="checkbox"
                    />
                    <span className="grid gap-0.5">
                      {copy.saveResult}
                      <span className={WORKFLOW_HINT_CLASS}>{copy.saveResultHint}</span>
                    </span>
                  </label>
                  {draft.saveResultOn ? (
                    <div className="grid gap-3 pl-6">
                      <WorkflowTriggerBasePicker
                        emptyLabel={messages.richNodes.chooseBase}
                        id={`${id}-result-base`}
                        onChange={chooseResultBase}
                        orpc={orpc}
                        value={draft.saveResult.baseId}
                      />
                      {draft.saveResult.baseId ? (
                        <div className="grid grid-cols-2 gap-2">
                          {(["titleField", "replyField"] as const).map((key) => (
                            <label
                              className="grid gap-1.5 text-muted-foreground text-xs"
                              htmlFor={`${id}-${key}`}
                              key={key}
                            >
                              {key === "titleField"
                                ? copy.saveResultTitleField
                                : copy.saveResultReplyField}
                              <select
                                className={WORKFLOW_SELECT_CLASS}
                                data-schedule-save-result-field={key}
                                id={`${id}-${key}`}
                                onChange={(event) =>
                                  set({
                                    saveResult: { ...draft.saveResult, [key]: event.target.value },
                                  })
                                }
                                value={draft.saveResult[key]}
                              >
                                <option value="">{copy.chooseField}</option>
                                {resultFields.map((field) => (
                                  <option key={field.id} value={field.slug}>
                                    {text(field.name)}
                                  </option>
                                ))}
                                {draft.saveResult[key] &&
                                basesQuery.isSuccess &&
                                !resultFields.some(
                                  (field) => field.slug === draft.saveResult[key],
                                ) ? (
                                  <option value={draft.saveResult[key]}>
                                    {draft.saveResult[key]}
                                  </option>
                                ) : null}
                              </select>
                            </label>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </>
            ) : null}

            {draft.kind === "function" ? (
              <>
                <WorkflowFunctionRunIn
                  onChange={(patch) => set(patch)}
                  value={{ runIn: draft.runIn, language: draft.language, packages: draft.packages }}
                />
                <WorkflowCodeField
                  examples={CODE_EXAMPLES}
                  id={`${id}-code`}
                  label={copy.code}
                  language={draft.language}
                  onChange={(code) => set({ code })}
                  runIn={draft.runIn}
                  value={draft.code}
                />
                <WorkflowSecretNames
                  onChange={(secrets) => set({ secrets })}
                  value={draft.secrets}
                />
              </>
            ) : null}

            {draft.kind === "webhook" ? (
              <>
                <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-2">
                  <WorkflowRequestFields
                    idPrefix={id}
                    method={draft.method}
                    onChange={set}
                    url={draft.url}
                    urlLabel={copy.url}
                    urlPlaceholder="https://example.com/hooks/daily"
                  />
                </div>
                <WorkflowWebhookHeaders
                  onChange={(headers) => set({ headers })}
                  value={draft.headers}
                />
                <p className={WORKFLOW_HINT_CLASS} data-schedule-secrets-tip="">
                  {fmt(copy.callSecretsTip, { example: "{{secrets.NAME}}" })}
                </p>
              </>
            ) : null}
          </section>

          {attempted && problem ? (
            <p
              className="text-destructive text-xs"
              data-schedule-form-problem={problem}
              role="alert"
            >
              {copy[problem]}
            </p>
          ) : null}
          {saveError ? (
            <p
              className="whitespace-pre-wrap break-words border border-destructive/40 bg-destructive/5 px-2 py-1.5 text-destructive text-xs leading-snug"
              data-schedule-save-error=""
              role="alert"
            >
              {presentCoreError(messages, locale, saveError, copy.saveFailed)}
            </p>
          ) : null}

          <DialogFooter className="gap-2 sm:space-x-0">
            {schedule ? (
              <Button
                className="h-auto min-h-9 whitespace-normal sm:mr-auto"
                data-schedule-open-canvas=""
                disabled={saving || changed}
                onClick={() => onOpenCanvas(schedule.workflowNodeId)}
                title={changed ? copy.editOnCanvasUnsaved : copy.editOnCanvasHint}
                type="button"
                variant="ghost"
              >
                {copy.editOnCanvas}
              </Button>
            ) : null}
            <Button
              disabled={saving}
              onClick={() => onOpenChange(false)}
              type="button"
              variant="outline"
            >
              {copy.cancel}
            </Button>
            <Button data-schedule-save="" disabled={saving} type="submit">
              {saving ? copy.saving : editing ? copy.save : copy.create}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
