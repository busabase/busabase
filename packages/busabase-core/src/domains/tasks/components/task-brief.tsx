"use client";

import type { TaskVO } from "busabase-contract/domains/tasks/types";
import { SPALink as Link } from "openlib/ui/dashboard";
import { RichText } from "../../dashboard/components/rich-text";
import { useTaskCopy } from "../hooks/use-task-copy";
import { describeDraft, draftsToDecide, fill } from "../utils/task-view";

/** Words that somebody has to read before doing anything. */
export function TaskQuote({ intro, text }: { intro: string; text: string }) {
  return (
    <div className="rounded-md bg-muted/40 px-3 py-2 text-sm">
      <p className="text-muted-foreground text-xs">{intro}</p>
      <RichText className="mt-0.5 leading-6">{text}</RichText>
    </div>
  );
}

export function TaskBrief({
  brief,
  className = "gap-3",
}: Pick<TaskVO, "brief"> & { className?: string }) {
  const { copy } = useTaskCopy();
  const parts = [
    [copy.why, brief.why],
    [copy.materials, brief.materials],
    [copy.doneWhen, brief.doneWhen],
  ].filter((part): part is [string, string] => Boolean(part[1]));
  if (parts.length === 0) return null;
  return (
    <dl className={`grid text-sm ${className}`} data-task-brief="">
      {parts.map(([label, text]) => (
        <div className="min-w-0" key={label}>
          <dt className="text-muted-foreground text-xs">{label}</dt>
          <dd className="mt-0.5">
            <RichText>{text}</RichText>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** What was prepared, in the words of whoever prepared it, and what was said since. */
export function TaskDrafts({ task }: { task: TaskVO }) {
  const { copy, nameOf } = useTaskCopy();
  const [only, ...more] = task.drafts;
  if (!only) return null;
  return (
    <>
      {more.length > 0 ? (
        <ul
          className="grid gap-1 rounded-md bg-muted/40 px-3 py-2 text-sm leading-6"
          data-task-draft=""
        >
          {task.drafts.map((draft) => (
            <li className="min-w-0" key={draft.changeRequestId}>
              {draft.href ? (
                <Link className="break-words text-primary hover:underline" href={draft.href}>
                  {describeDraft(draft) ?? copy.look}
                </Link>
              ) : (
                copy.draftHidden
              )}
            </li>
          ))}
        </ul>
      ) : only.message ? (
        <div className="rounded-md bg-muted/40 px-3 py-2" data-task-draft="">
          <RichText>{only.message}</RichText>
        </div>
      ) : null}
      {task.newWords && draftsToDecide(task).length > 0 ? (
        <TaskQuote
          intro={fill(copy.saidAfterDraft, { name: nameOf(task.newWords.author) })}
          text={task.newWords.text}
        />
      ) : null}
    </>
  );
}
