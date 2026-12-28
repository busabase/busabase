"use client";

import { useMutation } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { MAX_TASK_TITLE_CHARS, type TaskBrief } from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
import { Button } from "kui/button";
import { Dialog, DialogContent, DialogTitle } from "kui/dialog";
import { Input } from "kui/input";
import { ChevronDown } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { newCommentIdempotencyKey } from "../../../logic/comment-mentions";
import { DayTimePicker } from "../../dashboard/components/day-time-picker";
import { localTimeZone, useRefreshTasks } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import { describeDay, fill, localDay } from "../utils/task-view";
import { PersonPicker, type TaskContent } from "./person-picker";
import { TaskProblem } from "./task-parts";

interface Props {
  orpc: BusabaseQueryUtils;
  /** What it is about, when asked from beside something. */
  content?: TaskContent | null;
  onClose: () => void;
}

const LABEL_CLASS_NAME = "font-medium text-sm";
const DETAILS = ["why", "materials", "doneWhen"] as const satisfies readonly (keyof TaskBrief)[];

/** Asking somebody: what, who and by when. The rest is folded away. */
export function NewTaskDialog({ content = null, onClose, orpc }: Props) {
  const messages = useCoreI18n();
  const { copy, locale, nameOf, whyFailed } = useTaskCopy();
  const refresh = useRefreshTasks(orpc);
  const fieldId = useId();
  const [title, setTitle] = useState("");
  const [people, setPeople] = useState<UserRefVO[]>([]);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [brief, setBrief] = useState({ why: "", materials: "", doneWhen: "" });
  const [involved, setInvolved] = useState(false);
  // The same request sent again must not ask anybody twice.
  const attempt = useRef<{ content: string; key: string } | null>(null);

  const create = useMutation({
    mutationFn: async () => {
      const written = Object.fromEntries(
        DETAILS.flatMap((part) => (brief[part].trim() ? [[part, brief[part].trim()]] : [])),
      );
      const tasks = people.map((person) => ({
        title: title.trim(),
        assignee: person.id,
        brief: written,
        dueDate,
        visibility: involved ? ("involved" as const) : ("public" as const),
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
      });
    },
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });

  const [first] = people;
  const canSubmit = title.trim().length > 0 && first !== undefined && !create.isPending;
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
        <form className="grid gap-4" onSubmit={submit}>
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
            <PersonPicker content={content} onChange={setPeople} orpc={orpc} value={people} />
            {people.length > 1 ? (
              <p className="text-muted-foreground text-xs">{copy.eachOne}</p>
            ) : null}
          </div>
          <div className="grid gap-1.5">
            <label className={LABEL_CLASS_NAME} htmlFor={`${fieldId}-day`}>
              {copy.day}
            </label>
            <DayTimePicker
              ariaLabel={copy.day}
              className="h-9 w-48 rounded-md border border-border/70 px-3 text-sm"
              day={dueDate ?? ""}
              id={`${fieldId}-day`}
              includeTime={false}
              minDay={localDay(new Date())}
              onClear={() => setDueDate(null)}
              onPick={setDueDate}
              text={dueDate ? describeDay(dueDate, locale, new Date()) : null}
              time=""
            />
          </div>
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
                    maxLength={5000}
                    onChange={(event) =>
                      setBrief((current) => ({ ...current, [part]: event.target.value }))
                    }
                    value={brief[part]}
                  />
                </div>
              ))}
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  checked={involved}
                  onChange={(event) => setInvolved(event.target.checked)}
                  type="checkbox"
                />
                {copy.lockLabel}
              </label>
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
              {create.isPending
                ? copy.creating
                : people.length > 1
                  ? fill(copy.createMany, { count: people.length })
                  : first
                    ? fill(copy.create, { name: nameOf(first) })
                    : copy.createPlain}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
