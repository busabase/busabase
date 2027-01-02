"use client";

import type { TaskVO } from "busabase-contract/domains/tasks/types";
import { Lock } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import type { ComponentProps, ReactNode } from "react";
import { useTaskCopy } from "../hooks/use-task-copy";
import {
  describeTaskPeople,
  describeTaskState,
  fill,
  type TaskState,
  type TaskTone,
} from "../utils/task-view";

const TONES: Record<TaskTone, string> = {
  attention: "bg-review/17 text-review-strong dark:text-review-soft",
  active: "bg-ai/17 text-ai-strong dark:text-ai-soft",
  done: "bg-merged/17 text-merged-strong dark:text-merged-soft",
  quiet: "bg-muted text-muted-foreground",
};

export function TaskStateChip({ heading, task }: { heading?: string; task: TaskVO }) {
  const { copy, nameOf } = useTaskCopy();
  const state = describeTaskState(task, copy, nameOf);
  // The heading above it says the same already.
  return state.label === heading ? null : <StateChip state={state} />;
}

export function StateChip({ state: { label, tone } }: { state: TaskState }) {
  return (
    <span
      className={`inline-flex max-w-full rounded-full px-2 py-0.5 font-medium text-xs ${TONES[tone]}`}
      data-task-state={tone}
    >
      <span className="truncate">{label}</span>
    </span>
  );
}

export function TaskLock() {
  const { copy } = useTaskCopy();
  return (
    <span className="inline-flex shrink-0 text-muted-foreground" title={copy.locked}>
      <Lock aria-label={copy.locked} role="img" size={13} />
    </span>
  );
}

/** With `onOpen` a plain press opens the task where the reader is. A new tab still gets its page. */
export function TaskLink({
  onOpen,
  ...link
}: Omit<ComponentProps<"a">, "href" | "onClick"> & { href: string; onOpen?: () => void }) {
  if (!onOpen) return <Link {...link} />;
  return (
    <Link
      {...link}
      aria-haspopup="dialog"
      // Nothing is loaded, so there is no progress to show.
      data-nprogress="ignore"
      onClick={(event) => {
        event.preventDefault();
        onOpen();
      }}
    />
  );
}

/** On its day, where there is room for a title only: `name` says the rest. */
export function TaskOnDay({
  children,
  className,
  draggable,
  href,
  name,
  onOpen,
}: {
  children: ReactNode;
  className: string;
  draggable?: boolean;
  /** Its page, for what has one. */
  href?: string;
  name: string;
  onOpen: () => void;
}) {
  const shared = { "aria-label": name, children, className, draggable, title: name };
  return href ? (
    <TaskLink {...shared} href={href} onOpen={onOpen} />
  ) : (
    <button {...shared} aria-haspopup="dialog" onClick={onOpen} type="button" />
  );
}

/** "Lin asked you · New Year poster · Price change 1/3" */
export function TaskMeta({
  hideGroup = false,
  hidePlace = false,
  task,
}: {
  hideGroup?: boolean;
  hidePlace?: boolean;
  task: TaskVO;
}) {
  const { copy, nameOf } = useTaskCopy();
  const { group, place } = task;
  const progress =
    group && group.total > 1 && !hideGroup
      ? fill(copy.groupProgress, { done: group.done, total: group.total })
      : null;
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-muted-foreground text-xs leading-5">
      <span>{describeTaskPeople(task, copy, nameOf)}</span>
      {!hidePlace && place?.name ? (
        <>
          <span aria-hidden>·</span>
          {place.href ? (
            <Link
              className="min-w-0 truncate hover:text-foreground hover:underline"
              href={place.href}
            >
              {place.name}
            </Link>
          ) : (
            <span className="min-w-0 truncate">{place.name}</span>
          )}
        </>
      ) : null}
      {group && progress ? (
        <>
          <span aria-hidden>·</span>
          <Link
            className="min-w-0 truncate hover:text-foreground hover:underline"
            href={`/tasks/${group.id}`}
            title={progress}
          >
            {group.title && group.title !== task.title
              ? `${group.title} ${group.done}/${group.total}`
              : progress}
          </Link>
        </>
      ) : null}
    </p>
  );
}

export function TaskProblem({ children }: { children: ReactNode }) {
  return (
    <p
      className="rounded-md border border-rejected/35 bg-rejected/17 px-3 py-2 text-rejected-strong text-sm dark:text-rejected-soft"
      role="alert"
    >
      {children}
    </p>
  );
}
