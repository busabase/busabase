"use client";

import { useQuery } from "@tanstack/react-query";
import type {
  CommentMentionInputDTO,
  CommentMentionVO,
  CommentSubjectType,
  UserRefVO,
} from "busabase-contract/types";
import { Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { useCoreI18n } from "../../../i18n";
import { trimmedSubmission } from "../../../logic/comment-mentions";
import { normalizeAgentTargets } from "../../agents/utils/agent-targets";
import type { CommentsClient } from "../helpers/comments-client";
import {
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
}

/**
 * The one text box every comment is written in: a new comment, a reply and an
 * edit, on every kind of content. The text is cleared only once `onSubmit`
 * resolves, so a failed post never costs the person what they typed.
 */
export function CommentComposer({
  autoFocus = false,
  client,
  initial,
  isPending,
  knownPeople = [],
  onCancel,
  onSubmit,
  label,
  placeholder,
  submitLabel,
  subjectId,
  subjectType,
}: {
  autoFocus?: boolean;
  client: CommentsClient;
  /** The comment being edited. An edit offers people only: it cannot call an agent. */
  initial?: { body: string; mentions: readonly CommentMentionVO[] };
  isPending: boolean;
  /** Offered while the list of people who can open this content is loading or unavailable. */
  knownPeople?: readonly { id: string; user?: UserRefVO | null }[];
  onCancel?: () => void;
  onSubmit: (submission: CommentSubmission) => Promise<unknown>;
  /** Accessible name; defaults to "Add comment". The placeholder is only a hint. */
  label?: string;
  placeholder?: string;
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
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const isEdit = initial !== undefined;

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
  }, [autoFocus, initialLength]);

  // Both lists are fetched only once the user actually types `@`: probing the
  // machine for agent binaries every time a thread renders is a cost nobody
  // asked for.
  const pickerOpen = composer.query !== null;
  const catalogQuery = useQuery({
    enabled: pickerOpen && !isEdit,
    queryFn: () => client.listAgentCatalog(),
    queryKey: ["busabase", "agents", "catalog"],
    // A member without the agents floor gets a FORBIDDEN here; that is not an
    // error worth showing in a mention picker, it just means no agent rows.
    retry: false,
  });
  const peopleQuery = useQuery({
    enabled: pickerOpen,
    queryFn: () => client.listMentionableMembers({ subjectId, subjectType }),
    queryKey: ["busabase", "comments", subjectType, subjectId, "mentionable"],
    retry: false,
  });

  const candidates = useMemo<MentionCandidate[]>(() => {
    const people = mentionCandidatesFromUsers(
      peopleQuery.data ? peopleQuery.data.map((user) => ({ id: user.id, user })) : knownPeople,
    );
    const agents =
      catalogQuery.data && !isEdit
        ? mentionCandidatesFromAgents(normalizeAgentTargets(catalogQuery.data))
        : [];
    return [...agents, ...people];
  }, [catalogQuery.data, isEdit, knownPeople, peopleQuery.data]);

  const usedAgentIds = composer.mentions
    .filter((mention) => mention.type === "agent")
    .map((mention) => mention.id);
  const canSubmit = !isPending && composer.body.trim().length > 0;

  const submit = async () => {
    if (!canSubmit) return;
    // The server stores the TRIMMED body, so the spans have to be shifted to
    // match it. `trimmedSubmission` owns that arithmetic, shared with mobile.
    const submission = trimmedSubmission(composer.body, composer.mentions);
    try {
      await onSubmit(submission);
    } catch {
      // The caller shows why. The text stays here to be sent again.
      return;
    }
    composer.reset();
  };

  return (
    <div className="relative mt-2">
      <textarea
        aria-label={label ?? messages.comments.addComment}
        className="max-h-64 min-h-16 w-full resize-none field-sizing-content rounded-md border border-border/70 bg-card px-2.5 py-2 text-sm leading-6 outline-none transition-colors focus:border-primary"
        onBlur={composer.dismiss}
        onChange={(event) => composer.setBody(event.target.value, event.target.selectionStart ?? 0)}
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
          isLoading={!isEdit && catalogQuery.isPending}
          loadingLabel={messages.comments.mentionPickerLoading}
          onPick={(candidate) => focusCaret(composer.pick(candidate).caret)}
          onRetry={() => void catalogQuery.refetch()}
          query={composer.query.query}
          retryLabel={messages.comments.mentionPickerRetry}
          usedAgentIds={usedAgentIds}
        />
      ) : null}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        {usedAgentIds.length > 0 && !isEdit ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-ai-strong dark:text-ai-soft">
            <Sparkles size={11} />
            {messages.comments.agentWillRevise}
          </span>
        ) : (
          <span className="text-[11px] text-muted-foreground">
            {isEdit ? null : messages.comments.mentionHint}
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
