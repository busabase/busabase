"use client";

import { useMutation } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { TaskDetailVO } from "busabase-contract/domains/tasks/types";
import type { CommentVO } from "busabase-contract/types";
import {
  CalendarDays,
  Check,
  Circle,
  CornerUpRight,
  Lock,
  type LucideIcon,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Send,
  Undo2,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { CommentComposer } from "../../dashboard/components/comment-composer";
import { CommentItem } from "../../dashboard/components/comments";
import { RichText } from "../../dashboard/components/rich-text";
import { commentsClientFromOrpc } from "../../dashboard/helpers/comments-client";
import { formatFullTime, formatMoment } from "../../dashboard/helpers/format";
import { PeopleInText } from "../../people/components/person-name";
import { markPeople } from "../../people/utils/people-in-text";
import { useRefreshTasks } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import { describeTaskEvent, fill, taskEventWords } from "../utils/task-view";
import { TaskProblem } from "./task-parts";

const EVENT_ICONS: Record<string, LucideIcon> = {
  "task.created": Plus,
  "task.completed": Check,
  "task.reopened": RotateCcw,
  "task.cancelled": X,
  "task.claimed": Play,
  "task.released": Pause,
  "task.handed_in": Send,
  "task.joined": UserPlus,
  "task.left": UserMinus,
  "task.limited": Lock,
  "task.edited": Pencil,
  "task.reassigned": CornerUpRight,
  "task.due_changed": CalendarDays,
  "task.draft_approved": Check,
  "task.draft_prepared": Pencil,
  "task.draft_sent_back": Undo2,
  "task.draft_reworked": Pencil,
};

function EventIcon({ action }: { action: string }) {
  const Icon = EVENT_ICONS[action];
  return (
    // As wide as the face beside a comment, so the words of both start on one line.
    <span aria-hidden className="flex h-5 w-7 shrink-0 items-center justify-center">
      {Icon ? <Icon size={14} /> : <Circle size={8} />}
    </span>
  );
}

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
      const people = markPeople(nameOf);
      const who = `${people.nameOf(event.actor)}${via}`;
      const text = describeTaskEvent(event, copy, people.nameOf, who, locale, now);
      const words = taskEventWords(event, copy);
      if (!text) return [];
      return {
        at: event.createdAt,
        id: event.id,
        node: (
          <div
            className="flex gap-2.5 py-1 text-muted-foreground text-xs leading-5"
            data-task-event=""
          >
            <EventIcon action={event.action} />
            <div className="min-w-0 flex-1">
              <p>
                <PeopleInText parts={people.split(text)} />
                {" · "}
                <time dateTime={event.createdAt} title={formatFullTime(event.createdAt, locale)}>
                  {formatMoment(event.createdAt, locale)}
                </time>
              </p>
              {!words ? null : event.action === "task.edited" ? (
                <p className="whitespace-pre-wrap break-words text-foreground">{words}</p>
              ) : (
                <RichText className="text-foreground">{words}</RichText>
              )}
            </div>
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
