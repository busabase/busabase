"use client";

import { useQuery } from "@tanstack/react-query";
import type { CommentSubjectType, UserRefVO } from "busabase-contract/types";
import { Sparkles } from "lucide-react";
import { type RefObject, useMemo } from "react";
import { useLocation } from "wouter";
import { useCoreI18n } from "../../../i18n";
import { normalizeAgentTargets } from "../../agents/utils/agent-targets";
import type { CommentsClient } from "../helpers/comments-client";
import {
  type MentionCandidate,
  type MentionComposerState,
  MentionPicker,
  mentionCandidatesFromAgents,
  mentionCandidatesFromUsers,
} from "./mention-picker";

/** Everyone who can open this content, asked for only once somebody is about to write. */
export const useMentionablePeople = ({
  client,
  enabled,
  subjectId,
  subjectType,
}: {
  client: CommentsClient;
  enabled: boolean;
  subjectId: string;
  subjectType: CommentSubjectType;
}) =>
  useQuery({
    enabled,
    queryFn: () => client.listMentionableMembers({ subjectId, subjectType }),
    queryKey: ["busabase", "comments", subjectType, subjectId, "mentionable"],
    retry: false,
  });

/** Below the floor for agents: they have none to mention, which is not an error. */
const isForbidden = (error: unknown): boolean =>
  typeof error === "object" && error !== null && Reflect.get(error, "code") === "FORBIDDEN";

/**
 * The text box in which `@` names people and agents: comments, tasks and the
 * words a change is sent back with. The caller owns the text (`useMentionComposer`)
 * and what happens with it.
 */
export function MentionTextarea({
  className = "min-h-16",
  client,
  composer,
  disabled,
  knownPeople = [],
  label,
  offersAgents = true,
  onBlur,
  onCancel,
  onFocus,
  onSubmit,
  placeholder,
  subjectId,
  subjectType,
  textareaRef,
}: {
  className?: string;
  client: CommentsClient;
  composer: MentionComposerState;
  disabled?: boolean;
  /** Offered while the list of people who can open this content is loading or unavailable. */
  knownPeople?: readonly { id: string; user?: UserRefVO | null }[];
  /** Accessible name. The placeholder is only a hint. */
  label: string;
  offersAgents?: boolean;
  onBlur?: () => void;
  /** Escape, when it does not close the list. */
  onCancel?: () => void;
  onFocus?: () => void;
  /** Cmd or Ctrl with Enter. */
  onSubmit?: () => void;
  placeholder: string;
  subjectId: string;
  subjectType: CommentSubjectType;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const messages = useCoreI18n();
  const [, setLocation] = useLocation();
  // Agents are looked up only once the user actually types `@`: probing the
  // machine for agent binaries every time a thread renders is a cost nobody
  // asked for.
  const pickerOpen = composer.query !== null;
  const catalogQuery = useQuery({
    enabled: pickerOpen && offersAgents,
    queryFn: () => client.listAgentCatalog(),
    queryKey: ["busabase", "agents", "catalog"],
    retry: false,
  });
  const peopleQuery = useMentionablePeople({ client, enabled: pickerOpen, subjectId, subjectType });

  const agents = useMemo(
    () =>
      catalogQuery.data && offersAgents
        ? mentionCandidatesFromAgents(normalizeAgentTargets(catalogQuery.data))
        : [],
    [catalogQuery.data, offersAgents],
  );
  const candidates = useMemo<MentionCandidate[]>(
    () => [
      ...agents,
      ...mentionCandidatesFromUsers(
        peopleQuery.data ? peopleQuery.data.map((user) => ({ id: user.id, user })) : knownPeople,
      ),
    ],
    [agents, knownPeople, peopleQuery.data],
  );
  const hasNoAgents = offersAgents && catalogQuery.isSuccess && agents.length === 0;

  // The list hangs from this element: right below the text, whatever the box is laid out in.
  return (
    <div className="relative">
      <textarea
        aria-label={label}
        className={`max-h-64 w-full resize-none field-sizing-content rounded-md border border-border/70 bg-card px-2.5 py-2 text-sm leading-6 outline-none transition-colors focus:border-primary disabled:cursor-not-allowed disabled:opacity-60 ${className}`}
        data-field-escape={composer.query || onCancel ? "" : undefined}
        disabled={disabled}
        onBlur={onBlur ?? composer.dismiss}
        onChange={(event) => composer.setBody(event.target.value, event.target.selectionStart ?? 0)}
        onFocus={onFocus}
        onKeyDown={(event) => {
          if (event.key === "Escape" && (composer.query || onCancel)) {
            event.preventDefault();
            event.stopPropagation();
            if (composer.query) composer.dismiss();
            else onCancel?.();
          }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && onSubmit) {
            event.preventDefault();
            onSubmit();
          }
        }}
        placeholder={placeholder}
        ref={textareaRef}
        value={composer.body}
      />
      {composer.query ? (
        <MentionPicker
          candidates={candidates}
          emptyLabel={messages.comments.mentionPickerEmpty}
          errorLabel={messages.comments.mentionPickerError}
          isError={catalogQuery.isError && !isForbidden(catalogQuery.error)}
          isLoading={
            offersAgents ? catalogQuery.isPending : peopleQuery.isPending && candidates.length === 0
          }
          loadingLabel={messages.comments.mentionPickerLoading}
          onConnectAgent={hasNoAgents ? () => setLocation("/agents/new") : undefined}
          onPick={(candidate) => focusCaret(textareaRef, composer.pick(candidate).caret)}
          onRetry={() => void catalogQuery.refetch()}
          query={composer.query.query}
          retryLabel={messages.comments.mentionPickerRetry}
          usedAgentIds={composer.mentions
            .filter((mention) => mention.type === "agent")
            .map((mention) => mention.id)}
        />
      ) : null}
    </div>
  );
}

/** Once React has written the new text into the box. */
export const focusCaret = (box: RefObject<HTMLTextAreaElement | null>, caret: number) => {
  requestAnimationFrame(() => {
    box.current?.focus();
    box.current?.setSelectionRange(caret, caret);
  });
};

/** Said wherever the words are about to start an agent. */
export function AgentStartsHint() {
  const messages = useCoreI18n();
  return (
    <span className="inline-flex items-center gap-1 text-[11px] text-ai-strong dark:text-ai-soft">
      <Sparkles size={11} />
      {messages.comments.agentWillRevise}
    </span>
  );
}
