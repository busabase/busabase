import type { TaskVO } from "busabase-contract/domains/tasks/types";
import {
  draftsToDecide,
  fill,
  listenersOf,
  listNames,
  passesTurnTo,
  taskReplyMode,
} from "busabase-core/domains/tasks/utils/task-view";
import { newCommentIdempotencyKey, trimmedSubmission } from "busabase-core/logic/comment-mentions";
import { useMemo, useRef } from "react";
import { useMentionDraft } from "~/domains/review/hooks/use-mention-draft";
import { useTaskCopy } from "./use-task-copy";
import { useTaskActions } from "./use-tasks";

/**
 * The one box of a task. While a prepared change waits for this person's OK,
 * plain words tell the agent what should be different; words that name somebody
 * go to that person. Otherwise it is a conversation.
 */
export function useTaskWriter(task: TaskVO, isWriting: boolean) {
  const { copy, locale, nameOf } = useTaskCopy();
  const { say, sendBack } = useTaskActions();
  // The same text sent again is a retry and keeps its key; changed text is not.
  const attempt = useRef<{ content: string; key: string } | null>(null);
  const { assignee, requester } = task;
  const mode = taskReplyMode(task);
  const listeners = useMemo(() => listenersOf(task), [task]);
  const knownPeople = useMemo(() => listeners.map((user) => ({ id: user.id, user })), [listeners]);
  const draft = useMentionDraft({
    isWriting,
    knownPeople,
    subjectId: task.id,
    subjectType: "task",
    withAgents: false,
  });
  const names = listNames([...new Set(listeners.map(nameOf))], locale);
  const asked = draft.mentions.find(({ type }) => type === "member");
  const goesToAgent = mode === "agent" && !asked;

  const target = goesToAgent
    ? copy.goesToAgent
    : asked && passesTurnTo(task, asked.id)
      ? fill(copy.goesToAsked, { names: asked.label.replace(/^@/, "") })
      : names
        ? fill(copy.goesToEverybody, { names })
        : null;

  const send = async () => {
    const submission = trimmedSubmission(draft.body, draft.mentions);
    if (goesToAgent) {
      await sendBack.mutateAsync({
        changeRequestIds: draftsToDecide(task).map(({ changeRequestId }) => changeRequestId),
        reason: submission.body,
      });
    } else {
      const content = JSON.stringify(submission);
      if (attempt.current?.content !== content) {
        attempt.current = { content, key: newCommentIdempotencyKey() };
      }
      await say.mutateAsync({
        ...submission,
        idempotencyKey: attempt.current.key,
        taskId: task.id,
      });
      attempt.current = null;
    }
    draft.start();
  };

  return {
    draft,
    error: say.error ?? sendBack.error,
    isPending: say.isPending || sendBack.isPending,
    /** What the button that opens the box says. */
    label: {
      agent: copy.different,
      answer: copy.reply,
      ask: fill(copy.askPlaceholder, { name: nameOf(requester) }),
      say: names ? fill(copy.sayTo, { name: names }) : copy.say,
    }[mode],
    placeholder: {
      agent: copy.toAgentPlaceholder,
      answer: fill(copy.answerPlaceholder, { name: nameOf(assignee) }),
      ask: fill(copy.askPlaceholder, { name: nameOf(requester) }),
      say: names ? fill(copy.sayTo, { name: names }) : copy.say,
    }[mode],
    send,
    submitLabel: goesToAgent ? copy.sendBack : copy.send,
    /** Who will read this and whether it then waits for them. */
    target,
    /** Before the box opens. Words left in it are still there. */
    prepare: () => {
      say.reset();
      sendBack.reset();
      if (draft.body.trim() || mode !== "ask") return;
      const mention = `@${nameOf(requester)}`;
      draft.start(`${mention} `, [
        { type: "member", id: requester.id, start: 0, end: mention.length, label: mention },
      ]);
    },
  };
}
