"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { ChangeRequestTaskVO, ChangeRequestVO } from "busabase-contract/types";
import { Button } from "kui/button";
import { Loader2 } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { useState } from "react";
import { toast } from "sonner";
import { useLocation } from "wouter";
import { RichText } from "../../dashboard/components/rich-text";
import { useMarkTaskSeen, useRefreshTasks } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import { describeAfterYes, describeDraft, describeYes, fill } from "../utils/task-view";
import { TaskProblem } from "./task-parts";

/** The task a change belongs to. Null when its title is not for the reader. */
export function PreparedForTask({ task }: { task: ChangeRequestTaskVO }) {
  const { copy } = useTaskCopy();
  if (!task.id || !task.title) return null;
  return (
    <p className="text-sm leading-6">
      {fill(copy.preparedFor, { title: task.title })}{" "}
      <Link className="text-primary hover:underline" href={`/tasks/${task.id}`}>
        {copy.openTask}
      </Link>
    </p>
  );
}

/** For everybody but the person whose yes it needs. */
export function WaitsForTheirOk({ task }: { task: ChangeRequestTaskVO }) {
  const { copy, nameOf } = useTaskCopy();
  return (
    <div className="grid gap-2 text-sm leading-6" data-waits-for-ok="">
      <PreparedForTask task={task} />
      <p className="text-muted-foreground">
        {fill(copy.onlyTheySay, { name: nameOf(task.heldFor) })}
      </p>
    </div>
  );
}

interface Props {
  orpc: BusabaseQueryUtils;
  changeRequest: ChangeRequestVO;
  taskId: string;
  isRejecting: boolean;
  onReject: (changeRequestId: string, reason?: string) => void;
  onSettled?: () => void | Promise<void>;
}

/** Look, then one yes: the change takes effect and the task is done with it. */
export function YourOk({ changeRequest, isRejecting, onReject, onSettled, orpc, taskId }: Props) {
  const { copy, nameOf, whyFailed } = useTaskCopy();
  const refresh = useRefreshTasks(orpc);
  const [wantsOther, setWantsOther] = useState(false);
  const [note, setNote] = useState("");
  const [, navigate] = useLocation();
  const query = useQuery(orpc.tasks.get.queryOptions({ input: { taskId } }));
  const task = query.data;
  const approve = useMutation({
    // The version that came with the words on this page, not with the task: an agent
    // may be reworking them right now.
    mutationFn: () =>
      orpc.tasks.approve.call({
        taskId,
        draftsVersion: changeRequest.task?.draftsVersion ?? undefined,
      }),
    onSuccess: (after) => {
      toast.success(describeAfterYes(after, copy));
      // Nothing is left to do here, and the list has whatever waits next.
      navigate("/tasks");
    },
    onSettled: async () => {
      await Promise.all([refresh(), onSettled?.()]);
    },
  });
  const drafts = task?.drafts ?? [];
  const { count, explanation } = describeYes(drafts, changeRequest.status, copy);
  const isBusy = approve.isPending || isRejecting;
  const isStale = changeRequest.status === "conflict";
  const wasSentBack = changeRequest.status === "changes_requested";

  return (
    <div className="grid gap-3" data-your-ok="">
      {task ? <SeenHere orpc={orpc} task={task} /> : null}
      {changeRequest.task ? <PreparedForTask task={changeRequest.task} /> : null}
      <p className="text-muted-foreground text-sm leading-6">{explanation}</p>
      {drafts.length > 1 ? (
        <ul className="grid gap-1 text-sm">
          {drafts.map((draft) => (
            <li key={draft.changeRequestId}>
              {draft.changeRequestId === changeRequest.id || !draft.href ? (
                <span className="font-medium">{describeDraft(draft) ?? draft.changeRequestId}</span>
              ) : (
                <Link className="text-primary hover:underline" href={draft.href}>
                  {describeDraft(draft) ?? draft.changeRequestId}
                </Link>
              )}
              {draft.state === "redoing" ? (
                <span className="block text-muted-foreground text-xs">{copy.sentBackPlain}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {task?.newWords ? (
        <div className="rounded-md bg-muted/40 px-3 py-2 text-sm">
          <p className="text-muted-foreground text-xs">
            {fill(copy.saidAfterDraft, { name: nameOf(task.newWords.author) })}
          </p>
          <RichText className="mt-0.5 leading-6">{task.newWords.text}</RichText>
        </div>
      ) : null}
      {approve.error ? <TaskProblem>{whyFailed(approve.error)}</TaskProblem> : null}
      {!task && query.error ? <TaskProblem>{whyFailed(query.error)}</TaskProblem> : null}
      {count === 0 ? null : (
        <Button
          className="w-full"
          data-task-ok=""
          // Before the task is here nobody can know what the yes is to.
          disabled={isBusy || !task}
          onClick={() => approve.mutate()}
          type="button"
          variant={wasSentBack ? "outline" : "default"}
        >
          {approve.isPending ? <Loader2 className="animate-spin" size={16} /> : null}
          {count > 1 ? fill(copy.okMany, { count }) : copy.ok}
        </Button>
      )}
      {wasSentBack || isStale ? null : wantsOther ? (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (note.trim()) onReject(changeRequest.id, note.trim());
          }}
        >
          <textarea
            aria-label={copy.toAgentPlaceholder}
            // biome-ignore lint/a11y/noAutofocus: opened by pressing the button right above it
            autoFocus
            className="max-h-64 min-h-20 w-full resize-none field-sizing-content rounded-md border border-border/70 bg-card px-2.5 py-2 text-sm leading-6 outline-none transition-colors focus:border-primary"
            disabled={isBusy}
            onChange={(event) => setNote(event.target.value)}
            placeholder={copy.toAgentPlaceholder}
            value={note}
          />
          <Button
            className="w-full"
            disabled={isBusy || !note.trim()}
            type="submit"
            variant="outline"
          >
            {copy.sendBack}
          </Button>
        </form>
      ) : (
        <Button
          className="w-full"
          disabled={isBusy}
          onClick={() => setWantsOther(true)}
          type="button"
          variant="outline"
        >
          {copy.different}
        </Button>
      )}
    </div>
  );
}

function SeenHere({
  orpc,
  task,
}: {
  orpc: BusabaseQueryUtils;
  task: Parameters<typeof useMarkTaskSeen>[1];
}) {
  useMarkTaskSeen(orpc, task, true);
  return null;
}
