"use client";

import type {
  CommentMentionInputDTO,
  CommentMentionVO,
  CommentSubjectType,
  UserRefVO,
} from "busabase-contract/types";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { taskMessages } from "../../../i18n/tasks";
import { hasAgentMention, trimmedSubmission } from "../../../logic/comment-mentions";
import { describeDay, fill, localDay } from "../../tasks/utils/task-view";
import { useAgentIntegrationTarget } from "../agent-integration-context";
import type { CommentsClient } from "../helpers/comments-client";
import { useDraftFiles } from "../hooks/use-draft-files";
import { splitAttachedFiles } from "../utils/attached-files";
import { DayTimePicker } from "./day-time-picker";
import { AttachFilesButton, DraftFileList, DropFilesHint } from "./draft-files";
import { type DraftMention, useMentionComposer } from "./mention-picker";
import {
  AgentStartsHint,
  focusCaret,
  MentionTextarea,
  useMentionablePeople,
} from "./mention-textarea";
import { PRIMARY_ACTION_BUTTON_CLASS_NAME } from "./view-control-styles";

export interface CommentSubmission {
  body: string;
  mentions: CommentMentionInputDTO[];
  /** Hand it to the people it mentions, as a task each. */
  asTask?: { dueDate: string | null; timeZone: string };
}

/**
 * The one text box every comment is written in: a new comment, a reply and an
 * edit, on every kind of content. The text is cleared only once `onSubmit`
 * resolves, so a failed post never costs the person what they typed.
 */
export function CommentComposer({
  autoFocus = false,
  canAttach = true,
  canHandOver = false,
  client,
  describeTarget,
  initial,
  inputRef,
  isPending,
  knownPeople,
  onCancel,
  onSubmit,
  label,
  peopleOnly = false,
  placeholder,
  prefill,
  submitLabel,
  subjectId,
  subjectType,
}: {
  autoFocus?: boolean;
  /** Offers to send files along, to whoever may add any. */
  canAttach?: boolean;
  /** Offers to turn the comment into a task for the people it mentions. */
  canHandOver?: boolean;
  client: CommentsClient;
  /** Says under the box who the words go to, instead of the general hint. */
  describeTarget?: (mentions: readonly DraftMention[], isBlank: boolean) => ReactNode;
  /** The comment being edited. An edit offers people only: it cannot call an agent. */
  initial?: { body: string; mentions: readonly CommentMentionVO[] };
  /** For a button elsewhere that puts the cursor in this box. */
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  isPending: boolean;
  /** Offered while the list of people who can open this content is loading or unavailable. */
  knownPeople?: readonly { id: string; user?: UserRefVO | null }[];
  onCancel?: () => void;
  onSubmit: (submission: CommentSubmission) => Promise<unknown>;
  /** Accessible name; defaults to "Add comment". The placeholder is only a hint. */
  label?: string;
  /** Offers no agents to mention. */
  peopleOnly?: boolean;
  placeholder?: string;
  /** Mentioned as soon as somebody starts writing. The name can be deleted. */
  prefill?: { id: string; name: string };
  submitLabel: string;
  subjectId: string;
  subjectType: CommentSubjectType;
}) {
  const messages = useCoreI18n();
  // The files stand below the box, not as links in it.
  const [written] = useState(() => splitAttachedFiles(initial?.body ?? ""));
  const files = useDraftFiles(client, written.files);
  const composer = useMentionComposer(initial ? written.words : undefined, () =>
    (initial?.mentions ?? []).map((mention) => ({
      type: mention.type,
      id: mention.targetId,
      start: mention.start,
      end: mention.end,
      // The label is the literal text of the span, `@` included.
      label: (initial?.body ?? "").slice(mention.start, mention.end),
    })),
  );
  const locale = useCoreLocale();
  const taskCopy = taskMessages[locale];
  const spaceName = useAgentIntegrationTarget()?.targetSpaceName;
  const dayId = useId();
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = inputRef ?? ownRef;
  const isEdit = initial !== undefined;
  const [wasFocused, setWasFocused] = useState(false);
  const [handOver, setHandOver] = useState(false);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const prefilled = prefill ? `@${prefill.name} ` : null;
  const isBlank =
    files.files.length === 0 && [prefilled?.trim(), ""].includes(composer.body.trim());

  const initialLength = written.words.length;
  useEffect(() => {
    if (!autoFocus) return;
    const element = textareaRef.current;
    element?.focus();
    element?.setSelectionRange(initialLength, initialLength);
  }, [autoFocus, initialLength, textareaRef]);

  const peopleQuery = useMentionablePeople({
    client,
    enabled: wasFocused,
    subjectId,
    subjectType,
  });
  const callsAgent = hasAgentMention(composer.mentions);
  const canSubmit = !isPending && !isBlank && files.isReady;
  // A task goes to people; mentioning an agent asks that agent right here.
  const receivers = composer.mentions.filter((mention) => mention.type === "member");
  const canHandOverNow = canHandOver && receivers.length > 0 && !callsAgent;
  const readers = peopleQuery.data?.length;
  const audience =
    wasFocused && readers
      ? spaceName
        ? fmt(taskCopy.audienceIn, { space: spaceName, count: readers })
        : fmt(taskCopy.audience, { count: readers })
      : null;

  const submit = async () => {
    if (!canSubmit) return;
    // The server stores the TRIMMED body, so the spans have to be shifted to
    // match it. `trimmedSubmission` owns that arithmetic, shared with mobile.
    const words = trimmedSubmission(composer.body, composer.mentions);
    // The files come after the words, so the spans stay where they are.
    const submission = { ...words, body: files.withFiles(words.body) };
    try {
      await onSubmit(
        canHandOverNow && handOver
          ? {
              ...submission,
              asTask: { dueDate, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
            }
          : submission,
      );
    } catch {
      // The caller shows why. The text stays here to be sent again.
      return;
    }
    composer.reset();
    files.reset();
    setHandOver(false);
    setDueDate(null);
  };

  return (
    <div
      className="relative mt-2"
      data-unsaved-comment={initial || !isBlank ? true : undefined}
      {...(canAttach ? files.targetProps : {})}
    >
      <MentionTextarea
        client={client}
        composer={composer}
        knownPeople={knownPeople}
        label={label ?? messages.comments.addComment}
        offersAgents={!isEdit && !peopleOnly}
        onBlur={() => {
          if (prefilled && isBlank) composer.reset();
          else composer.dismiss();
        }}
        onCancel={onCancel}
        onFocus={() => {
          setWasFocused(true);
          if (!prefill || !prefilled || composer.body) return;
          const label = prefilled.trimEnd();
          composer.reset(prefilled, [
            { type: "member", id: prefill.id, label, start: 0, end: label.length },
          ]);
          focusCaret(textareaRef, prefilled.length);
        }}
        onSubmit={() => void submit()}
        placeholder={placeholder ?? messages.comments.placeholder}
        subjectId={subjectId}
        subjectType={subjectType}
        textareaRef={textareaRef}
      />
      {files.files.length > 0 ? (
        <div className="mt-1.5">
          <DraftFileList draft={files} />
        </div>
      ) : null}
      {canHandOverNow ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm" data-hand-over="">
          <label className="flex cursor-pointer items-center gap-2" title={taskCopy.handToHint}>
            <input
              checked={handOver}
              onChange={(event) => setHandOver(event.target.checked)}
              type="checkbox"
            />
            {fill(taskCopy.handTo, {
              names: receivers.map(({ label: name }) => name.replace(/^@/, "")).join(", "),
            })}
          </label>
          {handOver ? (
            <DayTimePicker
              ariaLabel={taskCopy.day}
              className="h-7 rounded-md border border-border/70 px-2 text-xs"
              day={dueDate ?? ""}
              id={dayId}
              includeTime={false}
              minDay={localDay(new Date())}
              onClear={() => setDueDate(null)}
              onPick={setDueDate}
              text={dueDate ? describeDay(dueDate, locale, new Date()) : null}
              time=""
            />
          ) : null}
        </div>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        {callsAgent && !isEdit ? (
          <AgentStartsHint />
        ) : (
          <span className="text-[11px] text-muted-foreground">
            {isEdit
              ? null
              : (describeTarget?.(composer.mentions, isBlank) ??
                audience ??
                messages.comments.mentionHint)}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1">
          {canAttach ? <AttachFilesButton draft={files} /> : null}
          {onCancel ? (
            <button
              className="rounded-md px-3 py-1.5 text-muted-foreground text-xs transition-colors hover:bg-muted/60 hover:text-foreground"
              onClick={onCancel}
              type="button"
            >
              {messages.common.cancel}
            </button>
          ) : null}
          <button
            className={PRIMARY_ACTION_BUTTON_CLASS_NAME}
            disabled={!canSubmit}
            onClick={() => void submit()}
            type="button"
          >
            {isPending ? messages.comments.posting : submitLabel}
          </button>
        </span>
      </div>
      <DropFilesHint draft={files} />
    </div>
  );
}
