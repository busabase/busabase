"use client";

import { useQuery } from "@tanstack/react-query";
import type {
  CommentMentionInputDTO,
  CommentMentionVO,
  CommentSubjectType,
  UserRefVO,
} from "busabase-contract/types";
import { Sparkles } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId, useMemo, useRef, useState } from "react";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { taskMessages } from "../../../i18n/tasks";
import { trimmedSubmission } from "../../../logic/comment-mentions";
import { normalizeAgentTargets } from "../../agents/utils/agent-targets";
import { describeDay, fill, localDay } from "../../tasks/utils/task-view";
import { useAgentIntegrationTarget } from "../agent-integration-context";
import type { CommentsClient } from "../helpers/comments-client";
import { DayTimePicker } from "./day-time-picker";
import {
  type DraftMention,
  type MentionCandidate,
  MentionPicker,
  mentionCandidatesFromAgents,
  mentionCandidatesFromUsers,
  useMentionComposer,
} from "./mention-picker";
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
  canHandOver = false,
  client,
  describeTarget,
  initial,
  inputRef,
  isPending,
  knownPeople = [],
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
  const composer = useMentionComposer(initial?.body, () =>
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
  const offersAgents = !isEdit && !peopleOnly;
  const [wasFocused, setWasFocused] = useState(false);
  const [handOver, setHandOver] = useState(false);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const prefilled = prefill ? `@${prefill.name} ` : null;
  const isBlank = [prefilled?.trim(), ""].includes(composer.body.trim());

  const focusCaret = (caret: number) => {
    requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (element) {
        element.focus();
        element.setSelectionRange(caret, caret);
      }
    });
  };

  const initialLength = initial?.body.length ?? 0;
  useEffect(() => {
    if (!autoFocus) return;
    const element = textareaRef.current;
    element?.focus();
    element?.setSelectionRange(initialLength, initialLength);
  }, [autoFocus, initialLength, textareaRef]);

  // Agents are looked up only once the user actually types `@`: probing the
  // machine for agent binaries every time a thread renders is a cost nobody
  // asked for. Who can read this is asked when somebody is about to write.
  const pickerOpen = composer.query !== null;
  const catalogQuery = useQuery({
    enabled: pickerOpen && offersAgents,
    queryFn: () => client.listAgentCatalog(),
    queryKey: ["busabase", "agents", "catalog"],
    // A member without the agents floor gets a FORBIDDEN here; that is not an
    // error worth showing in a mention picker, it just means no agent rows.
    retry: false,
  });
  const peopleQuery = useQuery({
    enabled: pickerOpen || wasFocused,
    queryFn: () => client.listMentionableMembers({ subjectId, subjectType }),
    queryKey: ["busabase", "comments", subjectType, subjectId, "mentionable"],
    retry: false,
  });

  const candidates = useMemo<MentionCandidate[]>(() => {
    const people = mentionCandidatesFromUsers(
      peopleQuery.data ? peopleQuery.data.map((user) => ({ id: user.id, user })) : knownPeople,
    );
    const agents =
      catalogQuery.data && offersAgents
        ? mentionCandidatesFromAgents(normalizeAgentTargets(catalogQuery.data))
        : [];
    return [...agents, ...people];
  }, [catalogQuery.data, knownPeople, offersAgents, peopleQuery.data]);

  const usedAgentIds = composer.mentions
    .filter((mention) => mention.type === "agent")
    .map((mention) => mention.id);
  const canSubmit = !isPending && !isBlank;
  // A task goes to people; mentioning an agent asks that agent right here.
  const receivers = composer.mentions.filter((mention) => mention.type === "member");
  const canHandOverNow = canHandOver && receivers.length > 0 && usedAgentIds.length === 0;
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
    const submission = trimmedSubmission(composer.body, composer.mentions);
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
    setHandOver(false);
    setDueDate(null);
  };

  return (
    <div className="relative mt-2" data-unsaved-comment={initial || !isBlank ? true : undefined}>
      <textarea
        aria-label={label ?? messages.comments.addComment}
        className="max-h-64 min-h-16 w-full resize-none field-sizing-content rounded-md border border-border/70 bg-card px-2.5 py-2 text-sm leading-6 outline-none transition-colors focus:border-primary"
        onBlur={() => {
          if (prefilled && isBlank) composer.reset();
          else composer.dismiss();
        }}
        onChange={(event) => composer.setBody(event.target.value, event.target.selectionStart ?? 0)}
        onFocus={() => {
          setWasFocused(true);
          if (!prefill || !prefilled || composer.body) return;
          const label = prefilled.trimEnd();
          composer.reset(prefilled, [
            { type: "member", id: prefill.id, label, start: 0, end: label.length },
          ]);
          focusCaret(prefilled.length);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && (composer.query || onCancel)) {
            event.preventDefault();
            event.stopPropagation();
            if (composer.query) composer.dismiss();
            else onCancel?.();
          }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void submit();
          }
        }}
        placeholder={placeholder ?? messages.comments.placeholder}
        ref={textareaRef}
        value={composer.body}
      />
      {composer.query ? (
        <MentionPicker
          candidates={candidates}
          emptyLabel={messages.comments.mentionPickerEmpty}
          errorLabel={messages.comments.mentionPickerError}
          isError={catalogQuery.isError}
          isLoading={offersAgents ? catalogQuery.isPending : peopleQuery.isPending}
          loadingLabel={messages.comments.mentionPickerLoading}
          onPick={(candidate) => focusCaret(composer.pick(candidate).caret)}
          onRetry={() => void catalogQuery.refetch()}
          query={composer.query.query}
          retryLabel={messages.comments.mentionPickerRetry}
          usedAgentIds={usedAgentIds}
        />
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
        {usedAgentIds.length > 0 && !isEdit ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-ai-strong dark:text-ai-soft">
            <Sparkles size={11} />
            {messages.comments.agentWillRevise}
          </span>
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
    </div>
  );
}
