"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { DialogTitle } from "kui/dialog";
import { ListTodo } from "lucide-react";
import { EmptyState } from "../../dashboard/components/primitives";
import { useTaskCopy } from "../hooks/use-task-copy";
import { TaskDetails } from "./task-details";
import { LoadingRows, LoadProblem } from "./task-page-parts";

/** One task, read by its address: on its own page, or over the calendar. */
export function TaskById({
  isInDialog = false,
  orpc,
  taskId,
  title,
}: {
  isInDialog?: boolean;
  orpc: BusabaseQueryUtils;
  taskId: string;
  title?: string;
}) {
  const { copy } = useTaskCopy();
  const query = useQuery({
    ...orpc.tasks.get.queryOptions({ input: { taskId } }),
    retry: false,
  });
  if (query.data) return <TaskDetails isInDialog={isInDialog} orpc={orpc} task={query.data} />;
  return (
    <div className="grid gap-5">
      {isInDialog ? (
        <DialogTitle className={title ? "text-xl leading-8" : "sr-only"}>
          {title ?? copy.title}
        </DialogTitle>
      ) : null}
      {query.isPending ? (
        <LoadingRows />
      ) : (query.error as { code?: string } | null)?.code === "NOT_FOUND" ? (
        <EmptyState body={copy.notFoundBody} icon={ListTodo} title={copy.notFound} />
      ) : (
        <LoadProblem error={query.error} onRetry={() => void query.refetch()} />
      )}
    </div>
  );
}
