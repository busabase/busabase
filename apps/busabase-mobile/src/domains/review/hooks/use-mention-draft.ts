import { skipToken, useQuery } from "@tanstack/react-query";
import type { AgentCatalogEntryVO } from "busabase-contract/domains/agents/types";
import type { CommentSubjectType, UserRefVO } from "busabase-contract/types";
import { normalizeAgentTargets } from "busabase-core/domains/agents/utils/agent-targets";
import {
  applyMentionPick,
  type DraftCommentMention,
  findMentionQuery,
  reanchorMentions,
} from "busabase-core/logic/comment-mentions";
import { useMemo, useState } from "react";
import { isMissingRouteError } from "~/api/mobile-api-compat";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";

export interface MentionCandidate {
  type: "member" | "agent";
  id: string;
  label: string;
  hint?: string | null;
}

export interface KnownPerson {
  id: string;
  user: UserRefVO | null | undefined;
}

interface Options {
  subjectType: CommentSubjectType;
  subjectId: string;
  /** Nothing is asked of the server, and nobody offered, before somebody writes. */
  isWriting: boolean;
  withAgents: boolean;
  /** Offered when the server cannot say who may read this. */
  knownPeople: readonly KnownPerson[];
}

const MAX_SUGGESTIONS = 6;

/** Text that can name people and agents, and who could be meant right now. */
export function useMentionDraft({
  isWriting,
  knownPeople,
  subjectId,
  subjectType,
  withAgents,
}: Options) {
  const buda = useBusabaseOrpc();
  const [body, setBody] = useState("");
  const [mentions, setMentions] = useState<DraftCommentMention[]>([]);
  const [caret, setCaret] = useState(0);
  const mentionQuery = findMentionQuery(body, caret, mentions);

  // Only probed once the user actually types `@`. On a phone this also means a
  // read-only browse of a thread never asks the server about agents at all.
  const catalogQuery = useQuery(
    buda && isWriting && mentionQuery && withAgents
      ? { ...buda.orpc.agents.catalog.queryOptions(), retry: false }
      : { queryKey: ["no-connection", "agents", "catalog"], queryFn: skipToken },
  );

  // Everyone who can open this content. An older server has no such route, and
  // then the people already in the thread are what this app knows.
  const peopleQuery = useQuery(
    buda && isWriting && mentionQuery
      ? {
          ...buda.orpc.comments.mentionable.queryOptions({ input: { subjectType, subjectId } }),
          retry: (count: number, error: unknown) => !isMissingRouteError(error) && count < 1,
        }
      : {
          queryKey: ["no-connection", "comments", subjectType, subjectId, "mentionable"],
          queryFn: skipToken,
        },
  );

  const candidates = useMemo<MentionCandidate[]>(() => {
    const people = new Map<string, MentionCandidate>();
    const known = peopleQuery.data?.map((user) => ({ id: user.id, user })) ?? knownPeople;
    for (const { id, user } of known) {
      if (people.has(id)) continue;
      people.set(id, {
        type: "member",
        id,
        label: user?.name?.trim() || user?.email?.trim() || id,
        hint: user?.email ?? null,
      });
    }
    const agents = normalizeAgentTargets((catalogQuery.data ?? []) as AgentCatalogEntryVO[]).map(
      (target) => ({
        type: "agent" as const,
        id: target.slug,
        label: target.name,
        hint: target.connectorName ?? null,
      }),
    );
    return [...agents, ...people.values()];
  }, [catalogQuery.data, knownPeople, peopleQuery.data]);

  const suggestions = useMemo(() => {
    if (!isWriting || !mentionQuery) return null;
    const needle = mentionQuery.query.trim().toLowerCase();
    const usedAgentIds = mentions.filter((m) => m.type === "agent").map((m) => m.id);
    return candidates
      .filter((candidate) => !(candidate.type === "agent" && usedAgentIds.includes(candidate.id)))
      .filter(
        (candidate) =>
          needle.length === 0 ||
          candidate.label.toLowerCase().includes(needle) ||
          candidate.id.toLowerCase().includes(needle),
      )
      .slice(0, MAX_SUGGESTIONS);
  }, [candidates, isWriting, mentionQuery, mentions]);

  return {
    body,
    mentions,
    /** Null while nobody is being named. */
    suggestions,
    isLoadingSuggestions: peopleQuery.isLoading || catalogQuery.isLoading,
    setCaret,
    start: (text = "", spans: DraftCommentMention[] = []) => {
      setBody(text);
      setMentions(spans);
      setCaret(text.length);
    },
    change: (next: string) => {
      setBody(next);
      setMentions((current) => reanchorMentions(next, current));
    },
    pick: (candidate: MentionCandidate) => {
      if (!mentionQuery) return;
      const applied = applyMentionPick(body, mentions, mentionQuery, candidate);
      setBody(applied.body);
      setMentions(applied.mentions);
      setCaret(applied.caret);
    },
  };
}

export type MentionDraft = ReturnType<typeof useMentionDraft>;
