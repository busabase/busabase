"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { Button } from "kui/button";
import { ListTodo, UserRoundPlus } from "lucide-react";
import { useState } from "react";
import { useIsAnonymousVisitor } from "../../dashboard/visitor-context";
import { useTaskCopy } from "../hooks/use-task-copy";
import { draftsToDecide, fill, isTaskClosed } from "../utils/task-view";
import { NewTaskDialog } from "./new-task-dialog";
import type { TaskContent } from "./person-picker";
import { TaskCard } from "./task-card";
import { TaskProblem } from "./task-parts";

/** Beside content there is room for what matters now; the task page has the rest. */
const SHOWN = 20;

/** The same request for the button and the panel, so a page asks once. */
const useContentTasks = (
  orpc: BusabaseQueryUtils,
  { nodeId, recordId }: Pick<TaskContent, "nodeId" | "recordId">,
) =>
  useQuery({
    ...orpc.tasks.list.queryOptions({
      input: { ...(recordId ? { recordId } : { nodeId }), status: "all", pageSize: SHOWN },
    }),
    enabled: !useIsAnonymousVisitor(),
    retry: false,
  });

interface ContentTasksProps {
  orpc: BusabaseQueryUtils;
  content: TaskContent;
}

/** The tasks on a page or a record, open ones first, and asking for another. */
export function ContentTasks({ content, orpc }: ContentTasksProps) {
  const { copy, whyFailed } = useTaskCopy();
  const isAnonymous = useIsAnonymousVisitor();
  const query = useContentTasks(orpc, content);
  const [isAsking, setIsAsking] = useState(false);
  const [showsFinished, setShowsFinished] = useState(false);
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  if (isAnonymous) return null;

  const tasks = query.data?.items ?? [];
  const open = tasks.filter((task) => !isTaskClosed(task));
  const finished = tasks.filter(isTaskClosed);
  // The only one, and the reader is in it: that is probably what they came for.
  const [only] = open;
  const openByItself =
    only && open.length === 1 && (only.you.assignee || only.you.requester) ? only.id : null;

  const renderCard = (task: (typeof tasks)[number]) => {
    const expanded = toggled.get(task.id) ?? task.id === openByItself;
    return (
      <TaskCard
        expanded={expanded}
        hidePlace={task.place?.recordId === content.recordId}
        key={task.id}
        onToggle={() => setToggled(new Map(toggled).set(task.id, !expanded))}
        orpc={orpc}
        task={task}
      />
    );
  };

  return (
    <section className="grid gap-2" data-content-tasks="">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-sm">{copy.title}</h2>
        <Button onClick={() => setIsAsking(true)} size="sm" type="button" variant="outline">
          <UserRoundPlus className="size-3.5" />
          {copy.askHere}
        </Button>
      </div>
      {query.isError ? <TaskProblem>{whyFailed(query.error, copy.loadFailed)}</TaskProblem> : null}
      {open.map(renderCard)}
      {finished.length > 0 ? (
        <>
          <button
            aria-expanded={showsFinished}
            className="justify-self-start text-muted-foreground text-xs hover:text-foreground hover:underline"
            onClick={() => setShowsFinished(!showsFinished)}
            type="button"
          >
            {fill(copy.finishedHere, { count: finished.length })}
          </button>
          {showsFinished ? finished.map(renderCard) : null}
        </>
      ) : null}
      {isAsking ? (
        <NewTaskDialog content={content} onClose={() => setIsAsking(false)} orpc={orpc} />
      ) : null}
    </section>
  );
}

/** In the page's top bar, only while something on it is open. */
export function ContentTasksButton({
  content,
  onOpen,
  orpc,
}: ContentTasksProps & { onOpen: () => void }) {
  const { copy } = useTaskCopy();
  const query = useContentTasks(orpc, content);
  const open = (query.data?.items ?? []).filter((task) => !isTaskClosed(task));
  if (open.length === 0) return null;
  const hasDraft = open.some((task) => draftsToDecide(task).length > 0);
  const label = fill(copy.openHere, { count: open.length });
  const title = hasDraft ? `${label} · ${copy.draftHere}` : label;
  return (
    <Button
      aria-label={title}
      className="h-8 min-w-8 gap-1 px-2 text-muted-foreground shadow-none hover:bg-muted/70 hover:text-foreground"
      data-content-tasks-button=""
      onClick={onOpen}
      title={title}
      type="button"
      variant="ghost"
    >
      <ListTodo className="size-3.5" />
      <span className="text-xs tabular-nums">{open.length}</span>
      {hasDraft ? <span aria-hidden className="size-1.5 rounded-full bg-review" /> : null}
    </Button>
  );
}
