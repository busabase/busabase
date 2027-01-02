"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { DiscussionVO, MentionInboxItemVO, UserRefVO } from "busabase-contract/types";
import { ChevronDown, Loader2, MessageCircle } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { markdownOneLine } from "openlib/utils/markdown-preview";
import type { ReactNode } from "react";
import { useSearch } from "wouter";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { discussionMessages } from "../../../i18n/discussions";
import { PersonFace, PersonName } from "../../people/components/person-name";
import { WaitingListPage } from "../../waiting/components/waiting-list-page";
import { useWaitingCopy } from "../../waiting/components/waiting-row";
import { useOpensOnWaiting } from "../../waiting/hooks/use-opens-on-waiting";
import { useWaiting } from "../../waiting/hooks/use-waiting";
import { hasDiscussions, numbersOf } from "../../waiting/utils/waiting-view";
import {
  COMMENT_BY_PARAM,
  type CommentListKey,
  commentListHref,
  readCommentList,
} from "../helpers/comment-lists";
import { formatListTime } from "../helpers/format";
import { useSearchParams } from "../hooks/use-search-params";
import { NothingMatches, PersonFilter } from "./list-filters";
import { ListPage, ListTabs } from "./list-page";
import { EmptyState } from "./primitives";

interface Props {
  orpc: BusabaseQueryUtils;
}

/** What people say to each other, wherever in the space they said it. */
export function CommentsView({ orpc }: Props) {
  const asked = readCommentList(useSearch());
  const { data: waiting } = useWaiting(orpc);
  const opensOnWaiting = useOpensOnWaiting(waiting, "comments");
  const canWait = waiting !== null;
  const canShow = (key: CommentListKey) =>
    key === "waiting" ? canWait : key === "mentions" || hasDiscussions(waiting);
  const list = asked && canShow(asked) ? asked : canWait && opensOnWaiting ? "waiting" : "mentions";
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {list === "waiting" ? (
        <WaitingListPage
          area="comments"
          orpc={orpc}
          toolbar={<CommentListTabs active={list} orpc={orpc} />}
        />
      ) : list === "mentions" ? (
        <Mentions orpc={orpc} />
      ) : (
        <Discussions key={list} orpc={orpc} view={list} />
      )}
    </div>
  );
}

function CommentListTabs({ active, orpc }: Props & { active: CommentListKey }) {
  const { nav } = useCoreI18n();
  const { copy, locale } = useWaitingCopy();
  const words = discussionMessages[locale];
  const { data: waiting } = useWaiting(orpc);
  // On every tab: being named has to reach somebody who is not looking for it.
  const { data: mentions } = useQuery(
    orpc.comments.listMentions.queryOptions({ input: { page: 1, pageSize: 1 } }),
  );
  const tabs = [
    ...(waiting === null
      ? []
      : [{ count: numbersOf(waiting).comments, key: "waiting" as const, label: copy.yourTurn }]),
    { count: mentions?.unreadCount || undefined, key: "mentions" as const, label: words.mentions },
    ...(hasDiscussions(waiting)
      ? [
          { key: "joined" as const, label: words.joined },
          { key: "open" as const, label: words.open },
        ]
      : []),
  ];
  return (
    <ListTabs
      active={active}
      label={nav.comments}
      tabs={tabs.map((tab) => ({ ...tab, href: commentListHref(tab.key) }))}
    />
  );
}

/** Only what this person is in. */
function useCommentBy() {
  const { params, setParams } = useSearchParams();
  return {
    by: params.get(COMMENT_BY_PARAM) || undefined,
    setBy: (personId: string | null) => setParams({ [COMMENT_BY_PARAM]: personId }),
  };
}

/** The rows that were read, and the way to more of them. */
function CommentPages({
  active,
  children,
  empty,
  orpc,
  query,
}: Props & {
  active: CommentListKey;
  children: ReactNode[];
  empty: { body: string; title: string };
  query: {
    fetchNextPage: () => unknown;
    hasNextPage: boolean;
    isError: boolean;
    isFetchingNextPage: boolean;
    isPending: boolean;
    refetch: () => unknown;
  };
}) {
  const messages = useCoreI18n();
  const words = discussionMessages[useCoreLocale()];
  const { by, setBy } = useCommentBy();
  return (
    <ListPage
      empty={
        by ? (
          <NothingMatches onClear={() => setBy(null)} />
        ) : (
          <EmptyState body={empty.body} icon={MessageCircle} title={empty.title} />
        )
      }
      errorBody={words.loadFailed}
      groups={[
        {
          count: children.length,
          items: (
            <div className="grid gap-3">
              <ul className="divide-y" data-testid="comment-list">
                {children}
              </ul>
              {query.hasNextPage ? (
                <button
                  className="mx-auto inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 font-medium text-muted-foreground text-xs transition-colors hover:bg-muted/70 hover:text-foreground disabled:opacity-60"
                  disabled={query.isFetchingNextPage}
                  onClick={() => void query.fetchNextPage()}
                  type="button"
                >
                  {query.isFetchingNextPage ? (
                    <Loader2 aria-hidden className="size-3.5 animate-spin" />
                  ) : (
                    <ChevronDown aria-hidden className="size-3.5" />
                  )}
                  {query.isFetchingNextPage ? messages.common.loading : messages.search.loadMore}
                </button>
              ) : null}
            </div>
          ),
        },
      ]}
      isError={query.isError && children.length === 0}
      isLoading={query.isPending}
      onRetry={() => void query.refetch()}
      toolbar={
        <>
          <CommentListTabs active={active} orpc={orpc} />
          <PersonFilter onChange={setBy} orpc={orpc} value={by ?? null} />
        </>
      }
    />
  );
}

const PAGE_SIZE = 25;

function Mentions({ orpc }: Props) {
  const messages = useCoreI18n();
  const queryClient = useQueryClient();
  const { by } = useCommentBy();
  const query = useInfiniteQuery(
    orpc.comments.listMentions.infiniteOptions({
      input: (page: number) => ({ authorId: by, page, pageSize: PAGE_SIZE }),
      initialPageParam: 1,
      getNextPageParam: ({ total }, pages) =>
        total > pages.length * PAGE_SIZE ? pages.length + 1 : undefined,
    }),
  );
  const markRead = useMutation({
    ...orpc.comments.markMentionsRead.mutationOptions(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.comments.listMentions.key() }),
  });
  const mentions = new Map(
    query.data?.pages.flatMap(({ items }) => items).map((item) => [item.commentId, item]),
  );
  return (
    <CommentPages
      active="mentions"
      empty={{ body: messages.inbox.mentionsEmptyBody, title: messages.inbox.mentionsEmpty }}
      orpc={orpc}
      query={query}
    >
      {[...mentions.values()].map((item: MentionInboxItemVO) => (
        <CommentRow
          author={item.author}
          authorId={item.authorId}
          at={item.createdAt}
          body={item.body}
          href={item.href}
          isUnread={item.unread}
          key={item.commentId}
          // The row leads away already: the reader is reading it while this runs.
          onOpen={() => {
            if (item.unread) markRead.mutate({ commentId: item.commentId });
          }}
          place={item.place}
        />
      ))}
    </CommentPages>
  );
}

function Discussions({ orpc, view }: Props & { view: "joined" | "open" }) {
  const words = discussionMessages[useCoreLocale()];
  const { by } = useCommentBy();
  const query = useInfiniteQuery({
    ...orpc.comments.listDiscussions.infiniteOptions({
      input: (page: number) => ({ authorId: by, page, pageSize: PAGE_SIZE, view }),
      initialPageParam: 1,
      getNextPageParam: ({ hasMore }, pages) => (hasMore ? pages.length + 1 : undefined),
    }),
    // They come back from one of them, and may have answered or resolved it there.
    staleTime: 0,
  });
  // Something said meanwhile moves a discussion up, onto a page that was read already.
  const discussions = new Map(
    query.data?.pages.flatMap(({ items }) => items).map((item) => [item.id, item]),
  );
  return (
    <CommentPages
      active={view}
      empty={
        view === "joined"
          ? { body: words.joinedEmptyBody, title: words.joinedEmpty }
          : { body: words.openEmptyBody, title: words.openEmpty }
      }
      orpc={orpc}
      query={query}
    >
      {[...discussions.values()].map(({ first, last, ...discussion }: DiscussionVO) => (
        <CommentRow
          answer={last}
          at={(last ?? first).createdAt}
          author={first.author}
          authorId={first.authorId}
          body={first.body}
          // In a list of open ones it would say nothing.
          chip={discussion.open ? null : words.ended}
          href={discussion.href}
          key={discussion.id}
          place={discussion.place}
          replies={discussion.replies}
        />
      ))}
    </CommentPages>
  );
}

/** What somebody said and where, and the latest answer to it. */
function CommentRow({
  answer,
  at,
  author,
  authorId,
  body,
  chip,
  href,
  isUnread = false,
  onOpen,
  place,
  replies = 0,
}: {
  answer?: DiscussionVO["last"];
  at: string;
  author: UserRefVO | null;
  authorId: string;
  body: string;
  chip?: string | null;
  href: string | null;
  isUnread?: boolean;
  onOpen?: () => void;
  place: string | null;
  replies?: number;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const row = (
    <>
      {isUnread ? (
        <span
          aria-hidden
          className="absolute top-2 bottom-2 left-0 w-[3px] rounded-full bg-primary"
        />
      ) : null}
      <PersonFace
        className="mt-0.5 size-6"
        fallbackId={authorId}
        user={author}
        within={Boolean(href)}
      />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
          <PersonName
            className="shrink-0 font-medium text-foreground"
            fallbackId={authorId}
            user={author}
            within={Boolean(href)}
          />
          {place ? <span className="min-w-0 truncate">· {place}</span> : null}
          {isUnread ? (
            <span className="shrink-0 rounded-full bg-primary/12 px-1.5 py-0.5 font-medium text-[10px] text-primary">
              {messages.inbox.mentionsUnread}
            </span>
          ) : null}
          <span className="ml-auto flex shrink-0 items-center gap-2 pl-2">
            {chip ? (
              <span className="rounded border border-border/70 px-1 text-[10px] leading-4">
                {chip}
              </span>
            ) : null}
            {replies > 0 ? (
              <span className="inline-flex items-center gap-1">
                <MessageCircle aria-hidden size={12} />
                {replies}
              </span>
            ) : null}
            {formatListTime(at, locale)}
          </span>
        </span>
        <span className="truncate text-sm">{markdownOneLine(body)}</span>
        {answer ? (
          <span className="truncate text-muted-foreground text-xs">
            <PersonName
              className=""
              fallbackId={answer.authorId}
              user={answer.author}
              within={Boolean(href)}
            />
            {`: ${markdownOneLine(answer.body)}`}
          </span>
        ) : null}
      </span>
    </>
  );
  const className = "relative flex min-w-0 items-start gap-3 px-3 py-2.5";
  return (
    <li data-comment-row="">
      {href ? (
        <Link
          className={`${className} transition-colors hover:bg-accent/25`}
          href={href}
          onClick={onOpen}
        >
          {row}
        </Link>
      ) : (
        // Not left out: being mentioned would then never reach them.
        <div className={className} title={messages.inbox.mentionsNoLink}>
          {row}
        </div>
      )}
    </li>
  );
}
