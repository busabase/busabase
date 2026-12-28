"use client";

import { useMutation } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { TaskDetailVO } from "busabase-contract/domains/tasks/types";
import type { CommentVO } from "busabase-contract/types";
import { type ReactNode, useMemo, useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { CommentComposer } from "../../dashboard/components/comment-composer";
import { CommentItem } from "../../dashboard/components/comments";
import { commentsClientFromOrpc } from "../../dashboard/helpers/comments-client";
import { formatFullTime, formatMoment } from "../../dashboard/helpers/format";
import { useRefreshTasks } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import { describeTaskEvent, fill, taskEventWords } from "../utils/task-view";
import { TaskProblem } from "./task-parts";

interface Props {
  orpc: BusabaseQueryUtils;
  task: TaskDetailVO;
}

/** What people said and what happened, in the order it did. */
export function TaskTimeline({ orpc, task }: Props) {
  const messages = useCoreI18n();
  const { copy, locale, nameOf, whyFailed } = useTaskCopy();
  const client = useMemo(() => commentsClientFromOrpc(orpc), [orpc]);
  const refresh = useRefreshTasks(orpc);
  const [editing, setEditing] = useState<string | null>(null);
  const edit = useMutation({ mutationFn: client.updateComment, onSettled: refresh });
  const remove = useMutation({ mutationFn: client.deleteComment, onSettled: refresh });
  const problem = edit.error ?? remove.error;

  const renderComment = (comment: CommentVO) => (
    <CommentItem
      comment={comment}
      highlighted={false}
      isBusy={remove.isPending}
      onAction={() => remove.mutate(comment.id)}
      onEdit={() => setEditing(comment.id)}
    >
      {editing === comment.id ? (
        <CommentComposer
          autoFocus
          client={client}
          initial={{ body: comment.body, mentions: comment.mentions }}
          isPending={edit.isPending}
          label={messages.common.edit}
          onCancel={() => setEditing(null)}
          onSubmit={async (submission) => {
            await edit.mutateAsync({ ...submission, commentId: comment.id });
            setEditing(null);
          }}
          subjectId={task.id}
          subjectType="task"
          submitLabel={messages.comments.save}
        />
      ) : undefined}
    </CommentItem>
  );

  const now = new Date();
  // A note goes with what was done at the same moment, so that comes first.
  const entries: { at: string; id: string; node: ReactNode }[] = [
    ...task.history.flatMap((event) => {
      const via = event.via ? ` ${fill(messages.comments.via, { client: event.via })} ` : "";
      const who = `${nameOf(event.actor)}${via}`;
      const text = describeTaskEvent(event, copy, nameOf, who, locale, now);
      const words = taskEventWords(event);
      if (!text) return [];
      return {
        at: event.createdAt,
        id: event.id,
        node: (
          <div className="py-1.5 pl-9 text-muted-foreground text-xs leading-5" data-task-event="">
            <p>
              {text}
              {" · "}
              <time dateTime={event.createdAt} title={formatFullTime(event.createdAt, locale)}>
                {formatMoment(event.createdAt, locale)}
              </time>
            </p>
            {words ? (
              <p className="whitespace-pre-wrap break-words text-foreground">{words}</p>
            ) : null}
          </div>
        ),
      };
    }),
    ...task.messages.map((comment) => ({
      at: comment.createdAt,
      id: comment.id,
      node: renderComment(comment),
    })),
  ].sort((left, right) => left.at.localeCompare(right.at));

  return (
    <div>
      <ol aria-label={copy.history} className="grid">
        {entries.map(({ id, node }) => (
          <li key={id}>{node}</li>
        ))}
      </ol>
      {problem ? <TaskProblem>{whyFailed(problem)}</TaskProblem> : null}
    </div>
  );
}
