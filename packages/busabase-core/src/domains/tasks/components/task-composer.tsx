"use client";

import { useMutation } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { TaskVO } from "busabase-contract/domains/tasks/types";
import { Button } from "kui/button";
import { type RefObject, useMemo, useRef, useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { newCommentIdempotencyKey } from "../../../logic/comment-mentions";
import {
  CommentComposer,
  type CommentSubmission,
} from "../../dashboard/components/comment-composer";
import type { DraftMention } from "../../dashboard/components/mention-picker";
import { commentsClientFromOrpc } from "../../dashboard/helpers/comments-client";
import { useRefreshTasks, type useTaskActions } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import {
  draftsToDecide,
  fill,
  listenersOf,
  listNames,
  passesTurnTo,
  taskReplyMode,
} from "../utils/task-view";
import { TaskProblem } from "./task-parts";

const firstPerson = (mentions: readonly DraftMention[]) =>
  mentions.find((mention) => mention.type === "member");

interface Props {
  orpc: BusabaseQueryUtils;
  task: TaskVO;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** Nothing else is on the page, so a question can go straight to its answer. */
  isPage?: boolean;
}

/**
 * The one box of a task. While a prepared change waits for this person's OK,
 * plain words tell the agent what should be different; words that name somebody
 * go to that person. Otherwise it is a conversation.
 */
export function TaskComposer({ inputRef, isPage = false, orpc, task }: Props) {
  const { copy, locale, nameOf, whyFailed } = useTaskCopy();
  const refresh = useRefreshTasks(orpc);
  const client = useMemo(() => commentsClientFromOrpc(orpc), [orpc]);
  const attempt = useRef<{ content: string; key: string } | null>(null);
  const mode = taskReplyMode(task);
  const { assignee, requester } = task;

  const send = useMutation({
    mutationFn: async ({ body, mentions }: CommentSubmission) => {
      if (mode === "agent" && mentions.length === 0) {
        const changeRequestIds = draftsToDecide(task).map(({ changeRequestId }) => changeRequestId);
        await orpc.changeRequests.review.call({
          changeRequestIds,
          verdict: "rejected",
          reason: body,
        });
        return;
      }
      const content = JSON.stringify([body, mentions]);
      if (attempt.current?.content !== content) {
        attempt.current = { content, key: newCommentIdempotencyKey() };
      }
      await client.createComment({
        authorId: "local-admin",
        body,
        idempotencyKey: attempt.current.key,
        mentions,
        subjectId: task.id,
        subjectType: "task",
      });
      attempt.current = null;
    },
    onSettled: refresh,
  });

  const listeners = listenersOf(task);
  const names = listNames([...new Set(listeners.map(nameOf))], locale);

  const placeholder = {
    agent: copy.toAgentPlaceholder,
    answer: fill(copy.answerPlaceholder, { name: nameOf(assignee) }),
    ask: fill(copy.askPlaceholder, { name: nameOf(requester) }),
    say: names ? fill(copy.sayTo, { name: names }) : copy.say,
  }[mode];

  const describeTarget = (mentions: readonly DraftMention[], isBlank: boolean) => {
    const asked = firstPerson(mentions);
    // Their name is filled in with the first click; until then there is nothing to say.
    if (mode === "ask" && isBlank && !asked) return null;
    if (mode === "agent" && !asked) return copy.goesToAgent;
    if (asked && passesTurnTo(task, asked.id)) {
      return fill(copy.goesToAsked, { names: asked.label.replace(/^@/, "") });
    }
    // "No answer needed" would deny what an answer does.
    if (mode === "answer") return isBlank ? null : placeholder;
    return names ? fill(copy.goesToEverybody, { names }) : null;
  };

  return (
    <div className="grid gap-2">
      {send.error ? <TaskProblem>{whyFailed(send.error)}</TaskProblem> : null}
      <CommentComposer
        autoFocus={isPage && mode === "answer"}
        // The reason for a change is words only: nobody else could open a file in it.
        canAttach={mode !== "agent"}
        client={client}
        describeTarget={describeTarget}
        inputRef={inputRef}
        isPending={send.isPending}
        knownPeople={listeners.map((user) => ({ id: user.id, user }))}
        label={copy.say}
        onSubmit={(submission) => send.mutateAsync(submission)}
        peopleOnly
        placeholder={placeholder}
        prefill={mode === "ask" ? { id: requester.id, name: nameOf(requester) } : undefined}
        subjectId={task.id}
        subjectType="task"
        submitLabel={mode === "agent" ? copy.sendBack : copy.send}
      />
    </div>
  );
}

/** "Not finished": open it again and say what is missing. */
export function TaskReopenForm({
  actions,
  onDone,
}: {
  actions: ReturnType<typeof useTaskActions>;
  onDone: () => void;
}) {
  const messages = useCoreI18n();
  const { copy } = useTaskCopy();
  const [note, setNote] = useState("");
  return (
    <form
      className="grid gap-2"
      data-unsaved-comment={note.trim() ? true : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        actions.change(
          { status: "open", ...(note.trim() ? { note: note.trim() } : {}) },
          { onSuccess: onDone },
        );
      }}
    >
      <textarea
        aria-label={copy.notDonePlaceholder}
        // biome-ignore lint/a11y/noAutofocus: opened by pressing the button right above it
        autoFocus
        className="max-h-64 min-h-16 w-full resize-none field-sizing-content rounded-md border border-border/70 bg-card px-2.5 py-2 text-sm leading-6 outline-none transition-colors focus:border-primary"
        onChange={(event) => setNote(event.target.value)}
        placeholder={copy.notDonePlaceholder}
        value={note}
      />
      <div className="flex justify-end gap-2">
        <Button onClick={onDone} size="sm" type="button" variant="ghost">
          {messages.common.cancel}
        </Button>
        <Button disabled={actions.isPending} size="sm" type="submit">
          {copy.notDone}
        </Button>
      </div>
    </form>
  );
}
