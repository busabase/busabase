"use client";

import { useMutation } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { MAX_TASK_TITLE_CHARS, type TaskBrief } from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
import { Button } from "kui/button";
import { Dialog, DialogContent, DialogTitle } from "kui/dialog";
import { Input } from "kui/input";
import { ChevronDown } from "lucide-react";
import { type FormEvent, useId, useMemo, useRef, useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { newCommentIdempotencyKey } from "../../../logic/comment-mentions";
import {
  AttachFilesButton,
  DraftFileList,
  DropFilesHint,
} from "../../dashboard/components/draft-files";
import { assetUploadClientFromOrpc } from "../../dashboard/helpers/asset-upload-client";
import { useDraftFiles } from "../../dashboard/hooks/use-draft-files";
import { splitAttachedFiles } from "../../dashboard/utils/attached-files";
import { localTimeZone, useRefreshTasks } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import type { TaskDays } from "../utils/task-days";
import { fill } from "../utils/task-view";
import { DaysPicker, useAddFirstDay } from "./days-picker";
import { type Asked, PersonPicker, type TaskContent } from "./person-picker";
import { TaskProblem } from "./task-parts";

interface Props {
  orpc: BusabaseQueryUtils;
  /** What it is about, when asked from beside something. */
  content?: TaskContent | null;
  /** What was written down somewhere else before. */
  initial?: { title: string; materials: string } & TaskDays;
  /** Who is asked, when that is where it began. */
  person?: UserRefVO;
  /** Said on top, when it is not the ordinary new task. */
  hint?: string;
  /** What they had written down for themselves, which ends as others are asked. */
  personalTaskId?: string;
  onClose: () => void;
}

const LABEL_CLASS_NAME = "font-medium text-sm";
const MAX_BRIEF_CHARS = 5000;
const DETAILS = ["why", "materials", "doneWhen"] as const satisfies readonly (keyof TaskBrief)[];

/** Asking somebody: what, who and by when. The rest is folded away. */
export function NewTaskDialog({
  content = null,
  hint,
  initial,
  onClose,
  orpc,
  person,
  personalTaskId,
}: Props) {
  const messages = useCoreI18n();
  const { copy, nameOf, whyFailed } = useTaskCopy();
  const refresh = useRefreshTasks(orpc);
  const fieldId = useId();
  const [title, setTitle] = useState(initial?.title ?? "");
  const [asked, setAsked] = useState<Asked[]>(person ? [{ person }] : []);
  const [days, setDays] = useState<TaskDays>({
    startDate: initial?.startDate ?? null,
    dueDate: initial?.dueDate ?? null,
  });
  const firstDay = useAddFirstDay(days);
  // What others are about to read must be in sight before it is sent.
  const [written] = useState(() => splitAttachedFiles(initial?.materials ?? ""));
  const [showDetails, setShowDetails] = useState(Boolean(written.words));
  const [brief, setBrief] = useState({
    why: "",
    materials: written.words,
    doneWhen: "",
  });
  const client = useMemo(() => assetUploadClientFromOrpc(orpc), [orpc]);
  const files = useDraftFiles(client, written.files);
  const [involved, setInvolved] = useState(false);
  // Two people is what "only the two of us" takes.
  const canLimit = asked.length > 0 && asked.every(({ person }) => person);
  // The same request sent again must not ask anybody twice.
  const attempt = useRef<{ content: string; key: string } | null>(null);

  const create = useMutation({
    mutationFn: async () => {
      // The files are part of what the work needs.
      const parts = { ...brief, materials: files.withFiles(brief.materials.trim()) };
      const filled = Object.fromEntries(
        DETAILS.flatMap((part) => (parts[part].trim() ? [[part, parts[part].trim()]] : [])),
      );
      const whom = asked.map(({ person, team }) =>
        person ? { assignee: person.id } : { team: team.id },
      );
      // Nobody chosen is one task that waits for whoever has time.
      const tasks = (whom.length > 0 ? whom : [{}]).map((one) => ({
        ...one,
        title: title.trim(),
        brief: filled,
        ...days,
        visibility: involved && canLimit ? ("involved" as const) : ("public" as const),
        nodeId: content?.nodeId,
        recordId: content?.recordId,
      }));
      const request = JSON.stringify(tasks);
      if (attempt.current?.content !== request) {
        attempt.current = { content: request, key: newCommentIdempotencyKey() };
      }
      return orpc.tasks.create.call({
        tasks,
        timeZone: localTimeZone(),
        idempotencyKey: attempt.current.key,
        personalTaskId,
      });
    },
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });

  const [first, second] = asked;
  const canSubmit = title.trim().length > 0 && files.isReady && !create.isPending;
  const whoHint = !first
    ? copy.nobodyHint
    : second
      ? copy.eachOne
      : first.team
        ? copy.groupHint
        : null;
  const submitLabel = !first
    ? copy.createOpen
    : !second
      ? fill(copy.create, { name: first.person ? nameOf(first.person) : first.team.name })
      : canLimit
        ? fill(copy.createMany, { count: asked.length })
        : copy.createPlain;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) create.mutate();
  };

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && !create.isPending) onClose();
      }}
      open
    >
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] max-w-lg overflow-y-auto bg-card p-5"
        data-new-task=""
      >
        <DialogTitle className="text-base">{copy.newTask}</DialogTitle>
        <form className="relative grid gap-4" onSubmit={submit} {...files.targetProps}>
          <DropFilesHint draft={files} />
          {hint ? <p className="text-muted-foreground text-sm">{hint}</p> : null}
          {content?.name ? (
            <p className="text-muted-foreground text-sm">
              {fill(copy.on, { place: content.name })}
            </p>
          ) : null}
          <div className="grid gap-1.5">
            <label className={LABEL_CLASS_NAME} htmlFor={`${fieldId}-what`}>
              {copy.what}
            </label>
            <Input
              autoComplete="off"
              autoFocus
              id={`${fieldId}-what`}
              maxLength={MAX_TASK_TITLE_CHARS}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={copy.whatPlaceholder}
              value={title}
            />
          </div>
          <div className="grid gap-1.5">
            <span className={LABEL_CLASS_NAME}>{copy.who}</span>
            <PersonPicker content={content} onChange={setAsked} orpc={orpc} value={asked} />
            {whoHint ? <p className="text-muted-foreground text-xs">{whoHint}</p> : null}
          </div>
          <div className="grid gap-1.5">
            <label className={LABEL_CLASS_NAME} htmlFor={`${fieldId}-day`}>
              {copy.day}
            </label>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <DaysPicker
                adding={firstDay.adding}
                className="h-9 w-44 rounded-md border border-border/70 px-3 text-sm"
                days={days}
                id={`${fieldId}-day`}
                label={copy.day}
                onChange={setDays}
              />
              {firstDay.canAdd && !firstDay.adding ? (
                <button
                  className="text-muted-foreground text-sm hover:text-foreground"
                  onClick={firstDay.add}
                  type="button"
                >
                  {copy.addFirstDay}
                </button>
              ) : null}
            </div>
          </div>
          {files.canAttach || files.files.length > 0 ? (
            <div className="grid gap-1.5">
              <DraftFileList draft={files} />
              <div className="-ml-1.5">
                <AttachFilesButton draft={files} withLabel />
              </div>
            </div>
          ) : null}
          {showDetails ? (
            <div className="grid gap-4">
              {DETAILS.map((part) => (
                <div className="grid gap-1.5" key={part}>
                  <label className={LABEL_CLASS_NAME} htmlFor={`${fieldId}-${part}`}>
                    {copy[part]}
                  </label>
                  <textarea
                    className="max-h-48 min-h-16 w-full resize-none field-sizing-content rounded-md border border-border/70 bg-card px-2.5 py-2 text-sm leading-6 outline-none transition-colors focus:border-primary"
                    id={`${fieldId}-${part}`}
                    maxLength={
                      part === "materials"
                        ? MAX_BRIEF_CHARS - files.withFiles("…").length
                        : MAX_BRIEF_CHARS
                    }
                    onChange={(event) =>
                      setBrief((current) => ({ ...current, [part]: event.target.value }))
                    }
                    value={brief[part]}
                  />
                </div>
              ))}
              {canLimit ? (
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    checked={involved}
                    onChange={(event) => setInvolved(event.target.checked)}
                    type="checkbox"
                  />
                  {copy.lockLabel}
                </label>
              ) : null}
            </div>
          ) : (
            <button
              aria-expanded={false}
              className="inline-flex items-center gap-1 justify-self-start text-muted-foreground text-sm hover:text-foreground"
              onClick={() => setShowDetails(true)}
              type="button"
            >
              {copy.details}
              <ChevronDown aria-hidden size={14} />
            </button>
          )}
          {create.error ? <TaskProblem>{whyFailed(create.error)}</TaskProblem> : null}
          <div className="flex justify-end gap-2">
            <Button disabled={create.isPending} onClick={onClose} type="button" variant="ghost">
              {messages.common.cancel}
            </Button>
            <Button disabled={!canSubmit} type="submit">
              {create.isPending ? copy.creating : submitLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
