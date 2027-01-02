"use client";

import { Button } from "kui/button";
import { Input } from "kui/input";
import { cn } from "kui/utils";
import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  Loader2Icon,
  MessageSquareMoreIcon,
  PencilIcon,
  SearchIcon,
  SquarePauseIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { useChatUi } from "./labels";
import { type ChatDateGroup, chatDateGroup, formatChatDateTime, formatChatTime } from "./time";

/** Only the first three ask for the user's attention; `idle` and `ended` stay silent. */
export type ChatSessionStatus = "waiting" | "running" | "failed" | "idle" | "ended";

export interface ChatSessionItem {
  id: string;
  title: string;
  status: ChatSessionStatus;
  updatedAt: Date | string;
  unread?: boolean;
  /** Host badges right after the title, e.g. "shared". */
  titleSlot?: ReactNode;
  /** Host badges before the state or time, e.g. "scheduled". */
  meta?: ReactNode;
  /** Where a search hit lives; its folder row is not there to tell. */
  folderName?: string | null;
}

/** A named group above the days, e.g. a project. The host loads its sessions when it opens. */
export interface ChatSessionFolder {
  id: string;
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessions: readonly ChatSessionItem[];
  loading?: boolean;
  /** Below its sessions: the host's paging, or why they could not be loaded. */
  footer?: ReactNode;
}

export interface ChatSessionLabels {
  search: string;
  noMatches: string;
  empty: string;
  today: string;
  yesterday: string;
  earlier: string;
  rename: string;
  renameField: string;
  save: string;
  cancel: string;
  loadMore: string;
  loading: string;
  waiting: string;
  running: string;
  failed: string;
}

export const DEFAULT_CHAT_SESSION_LABELS: ChatSessionLabels = {
  search: "Search sessions",
  noMatches: "No matching sessions",
  empty: "No sessions yet",
  today: "Today",
  yesterday: "Yesterday",
  earlier: "Earlier",
  rename: "Rename",
  renameField: "Session name",
  save: "Save",
  cancel: "Cancel",
  loadMore: "Load more",
  loading: "Loading…",
  waiting: "Waiting for you",
  running: "Running",
  failed: "Failed",
};

/** Icon for a session that needs attention; nothing for a quiet one. */
export function ChatSessionStatusIcon({
  status,
  label,
  className,
}: {
  status: ChatSessionStatus;
  label?: string;
  className?: string;
}) {
  if (status === "idle" || status === "ended") return null;
  const accessible = label ? { role: "img", "aria-label": label } : { "aria-hidden": true };
  const base = cn("size-3.5 shrink-0", className);
  if (status === "running")
    return (
      <Loader2Icon
        {...accessible}
        className={cn(base, "animate-spin text-primary motion-reduce:animate-none")}
      />
    );
  if (status === "waiting")
    return <SquarePauseIcon {...accessible} className={cn(base, "text-amber-500")} />;
  return <XCircleIcon {...accessible} className={cn(base, "text-destructive")} />;
}

/**
 * What the sessions you are NOT looking at need from you, most urgent first:
 * a decision, then something unread or failed, then work still running.
 */
export function otherSessionsStatus(
  sessions: ReadonlyArray<Pick<ChatSessionItem, "id" | "status" | "unread">>,
  activeId: string | null | undefined,
): "waiting" | "failed" | "running" | null {
  const others = sessions.filter((session) => session.id !== activeId);
  if (others.some((session) => session.status === "waiting")) return "waiting";
  if (others.some((session) => session.unread || session.status === "failed")) return "failed";
  if (others.some((session) => session.status === "running")) return "running";
  return null;
}

/** The dot next to the switcher's title. */
export function ChatSessionAttentionDot({
  status,
  label,
}: {
  status: "waiting" | "failed" | "running" | null;
  label?: string;
}) {
  if (!status) return null;
  return (
    <span
      {...(label ? { role: "img", "aria-label": label, title: label } : { "aria-hidden": true })}
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        status === "waiting" && "bg-amber-500",
        status === "failed" && "bg-destructive",
        status === "running" && "bg-primary",
      )}
    />
  );
}

/** Leading icon of the switcher: the current session's state, or a plain chat bubble. */
export function ChatSessionLeadIcon({
  status,
  label,
}: {
  status?: ChatSessionStatus;
  label?: string;
}) {
  if (!status || status === "idle" || status === "ended")
    return <MessageSquareMoreIcon aria-hidden="true" className="size-3.5 shrink-0" />;
  return <ChatSessionStatusIcon status={status} label={label} />;
}

interface ChatSessionRenameInputProps {
  value: string;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  label?: string;
  className?: string;
}

/** The bare rename input: Enter or blur saves, Escape keeps the old name. */
export function ChatSessionRenameInput({
  value,
  onChange,
  onCommit,
  onCancel,
  inputRef,
  label = DEFAULT_CHAT_SESSION_LABELS.renameField,
  className,
}: ChatSessionRenameInputProps) {
  return (
    <Input
      ref={inputRef}
      value={value}
      aria-label={label}
      maxLength={120}
      // Lets a surrounding popover tell "cancel the rename" from "close me".
      data-session-rename=""
      onChange={(event) => onChange(event.target.value)}
      onBlur={onCommit}
      onKeyDown={(event) => {
        event.stopPropagation();
        // An IME confirms its candidate with Enter and drops it with Escape; that
        // is neither "save" nor "cancel". Safari only tells by the key code.
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") onCommit();
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
      className={cn("h-6 min-w-0 flex-1 px-1 py-0 text-sm", className)}
      autoFocus
      onClick={(event) => event.stopPropagation()}
    />
  );
}

/** Inline rename with its ✓ and ✕, for a place that has room for them. */
export function ChatSessionRenameField({
  labels,
  className,
  onCommit,
  onCancel,
  ...input
}: Omit<ChatSessionRenameInputProps, "label"> & {
  labels?: Partial<Pick<ChatSessionLabels, "renameField" | "save" | "cancel">>;
}) {
  const text = { ...DEFAULT_CHAT_SESSION_LABELS, ...labels };
  return (
    <div className={cn("flex w-full min-w-0 items-center gap-1", className)}>
      <ChatSessionRenameInput
        {...input}
        onCommit={onCommit}
        onCancel={onCancel}
        label={text.renameField}
      />
      <button
        type="button"
        aria-label={text.cancel}
        // Runs before the input's blur, which would otherwise save the edit.
        onMouseDown={(event) => {
          event.preventDefault();
          onCancel();
        }}
        onClick={onCancel}
        className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent"
      >
        <XIcon className="size-3" />
      </button>
      <button
        type="button"
        aria-label={text.save}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onCommit}
        className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent"
      >
        <CheckIcon className="size-3" />
      </button>
    </div>
  );
}

/** A session's title with its state, or its age when nothing needs attention. */
export function ChatSessionRowContent({
  title,
  titleSlot,
  meta,
  status,
  statusLabel,
  spellOutStatus = false,
  time,
  timeTitle,
  unread = false,
}: {
  title: string;
  /** Host badges right after the title. */
  titleSlot?: ReactNode;
  /** Host badges before the state or time. */
  meta?: ReactNode;
  status: ChatSessionStatus;
  statusLabel?: string;
  /** Write "waiting for you" and "failed" out next to their icon. */
  spellOutStatus?: boolean;
  time: string;
  timeTitle?: string;
  unread?: boolean;
}) {
  const attention = status !== "idle" && status !== "ended";
  return (
    <>
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
        <span className="block truncate font-normal text-sm leading-5" title={title}>
          {title}
        </span>
        {titleSlot}
      </span>
      <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground leading-none">
        {unread ? <span className="size-1.5 rounded-full bg-primary" /> : null}
        {meta}
        {spellOutStatus && statusLabel && (status === "waiting" || status === "failed") ? (
          <span
            className={cn(
              "flex items-center gap-1",
              status === "failed" ? "text-destructive" : "text-amber-600 dark:text-amber-400",
            )}
          >
            {statusLabel}
            <ChatSessionStatusIcon status={status} />
          </span>
        ) : attention ? (
          <ChatSessionStatusIcon status={status} label={statusLabel} />
        ) : (
          <span className="tabular-nums" title={timeTitle}>
            {time}
          </span>
        )}
      </span>
    </>
  );
}

/** Pure so it can be tested: newest first, then split by calendar day. */
export function groupChatSessions(
  sessions: readonly ChatSessionItem[],
  now = new Date(),
): Array<{ group: ChatDateGroup; sessions: ChatSessionItem[] }> {
  const sorted = [...sessions].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
  return (["today", "yesterday", "earlier"] as const)
    .map((group) => ({
      group,
      sessions: sorted.filter((session) => chatDateGroup(session.updatedAt, now) === group),
    }))
    .filter((entry) => entry.sessions.length > 0);
}

/** Below this many hits a search keeps pulling older pages in by itself. */
const ENOUGH_MATCHES = 8;

export interface ChatSessionListProps {
  sessions: readonly ChatSessionItem[];
  activeId?: string | null;
  onSelect: (id: string) => void;
  /** Omit to make names read-only. */
  onRename?: (id: string, title: string) => void;
  /** Host actions after the rename button. */
  renderActions?: (session: ChatSessionItem) => ReactNode;
  folders?: readonly ChatSessionFolder[];
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  /**
   * For a host whose server can search: hears what is typed, and answers with
   * `searchResults`, which join the loaded sessions. Without it a search loads
   * older pages until it has enough.
   */
  onQueryChange?: (query: string) => void;
  searchResults?: readonly ChatSessionItem[];
  searching?: boolean;
  autoFocusSearch?: boolean;
  labels?: Partial<ChatSessionLabels>;
  className?: string;
  itemTestId?: string;
}

/** Searchable session history, grouped by day, with inline rename and arrow-key movement. */
export function ChatSessionList({
  sessions,
  activeId,
  onSelect,
  onRename,
  renderActions,
  folders = [],
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  onQueryChange,
  searchResults,
  searching = false,
  autoFocusSearch = false,
  labels,
  className,
  itemTestId,
}: ChatSessionListProps) {
  const text = { ...DEFAULT_CHAT_SESSION_LABELS, ...labels };
  const { locale } = useChatUi();
  const root = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; previous: string; value: string } | null>(
    null,
  );
  // Removing a focused input can still fire its blur, which means "save". The
  // edit is closed here first, so a cancelled rename cannot be saved by it.
  const editing = useRef<string | null>(null);
  const needle = query.trim().toLocaleLowerCase(locale);
  const hits = (name: string) => name.toLocaleLowerCase(locale).includes(needle);
  // Results for the previous letters stay until the next ones arrive, so every
  // entry has to match what is typed now. A loaded session wins: it is fresher.
  const matches = needle
    ? [
        ...new Map(
          [
            ...(searchResults ?? []),
            ...folders.flatMap(({ name, sessions: inside }) =>
              inside.map((item) => ({ folderName: name, ...item })),
            ),
            ...sessions,
          ].map((item) => [item.id, item]),
        ).values(),
      ].filter(({ title }) => hits(title))
    : sessions;
  const groups = groupChatSessions(matches);
  const shownFolders = needle ? folders.filter(({ name }) => hits(name)) : folders;

  // Older sessions live on later pages: a search that only saw page one would
  // tell the user a session does not exist when it merely was not loaded.
  const searchFurther =
    !onQueryChange &&
    needle.length > 0 &&
    matches.length < ENOUGH_MATCHES &&
    hasMore &&
    !loadingMore;
  const loadMoreRef = useRef(onLoadMore);
  loadMoreRef.current = onLoadMore;
  useEffect(() => {
    if (searchFurther) loadMoreRef.current?.();
  }, [searchFurther]);

  const startRename = (session: ChatSessionItem) => {
    editing.current = session.id;
    setRenaming({ id: session.id, previous: session.title, value: session.title });
  };
  const cancelRename = () => {
    editing.current = null;
    setRenaming(null);
  };
  const commitRename = () => {
    if (!renaming || editing.current !== renaming.id) return;
    editing.current = null;
    const title = renaming.value.trim();
    if (title && title !== renaming.previous) onRename?.(renaming.id, title);
    setRenaming(null);
  };
  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const stops = Array.from(
      root.current?.querySelectorAll<HTMLElement>("[data-session-stop]") ?? [],
    );
    const index = stops.indexOf(document.activeElement as HTMLElement);
    const next = stops[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    event.preventDefault();
    next.focus();
  };

  const renderRow = (session: ChatSessionItem) => {
    const active = session.id === activeId;
    return (
      <li
        key={session.id}
        data-active={active || undefined}
        className={cn(
          "group/session flex min-w-0 items-center rounded-md transition-colors",
          active ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
        )}
      >
        {renaming?.id === session.id ? (
          <ChatSessionRenameField
            className="px-2 py-1.5"
            value={renaming.value}
            onChange={(value) => setRenaming({ ...renaming, value })}
            onCommit={commitRename}
            onCancel={cancelRename}
            labels={text}
          />
        ) : (
          <>
            <button
              type="button"
              data-session-stop=""
              data-session-id={session.id}
              data-testid={itemTestId}
              aria-current={active ? "true" : undefined}
              onClick={() => onSelect(session.id)}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2 outline-none max-md:min-h-11 [@media(hover:none)]:min-h-11 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChatSessionRowContent
                title={session.title}
                status={session.status}
                statusLabel={
                  session.status === "waiting" ||
                  session.status === "running" ||
                  session.status === "failed"
                    ? text[session.status]
                    : undefined
                }
                spellOutStatus
                time={formatChatTime(session.updatedAt, locale)}
                timeTitle={formatChatDateTime(session.updatedAt, locale)}
                unread={session.unread}
                titleSlot={session.titleSlot}
                meta={
                  needle && session.folderName ? (
                    <>
                      <span className="max-w-24 truncate leading-4">{session.folderName}</span>
                      {session.meta}
                    </>
                  ) : (
                    session.meta
                  )
                }
              />
            </button>
            {onRename || renderActions ? (
              // Zero width until needed, so a resting row gives the title all the room.
              <span className="flex w-0 shrink-0 items-center overflow-hidden focus-within:w-auto focus-within:pr-1 has-[[data-state=open]]:w-auto has-[[data-state=open]]:pr-1 group-hover/session:w-auto group-hover/session:pr-1 [@media(hover:none)]:w-auto [@media(hover:none)]:pr-1">
                {onRename ? (
                  <button
                    type="button"
                    aria-label={`${text.rename}: ${session.title}`}
                    title={text.rename}
                    onClick={() => startRename(session)}
                    className="flex size-6 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    <PencilIcon className="size-3.5" />
                  </button>
                ) : null}
                {renderActions?.(session)}
              </span>
            ) : null}
          </>
        )}
      </li>
    );
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys only move focus between the real controls inside
    <div ref={root} className={cn("flex min-h-0 flex-col", className)} onKeyDown={moveFocus}>
      <div className="relative shrink-0 p-2">
        <SearchIcon
          aria-hidden="true"
          className="-translate-y-1/2 absolute top-1/2 left-4 size-3.5 text-muted-foreground"
        />
        <Input
          data-session-stop=""
          type="search"
          value={query}
          autoFocus={autoFocusSearch}
          aria-label={text.search}
          placeholder={text.search}
          onChange={(event) => {
            setQuery(event.target.value);
            onQueryChange?.(event.target.value.trim());
          }}
          className="h-8 border-transparent bg-muted/60 pl-7 text-sm shadow-none focus-visible:border-ring/40 focus-visible:ring-0 focus-visible:ring-offset-0 [&::-webkit-search-cancel-button]:opacity-60 [&::-webkit-search-cancel-button]:grayscale"
        />
      </div>
      <div className="acp-chat-scrollbar min-h-0 flex-1 overflow-y-auto px-1 pb-1">
        {shownFolders.length > 0 ? (
          <ul className="pb-1">
            {shownFolders.map((folder) => (
              <li key={folder.id}>
                <button
                  type="button"
                  data-session-stop=""
                  aria-expanded={folder.open}
                  onClick={() => folder.onOpenChange(!folder.open)}
                  className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left text-sm outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11 [@media(hover:none)]:min-h-11"
                >
                  <FolderIcon
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                  <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                  <ChevronDownIcon
                    aria-hidden="true"
                    className={cn(
                      "size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
                      folder.open && "rotate-180",
                    )}
                  />
                </button>
                {folder.open ? (
                  <div className="ml-3.5 border-border/60 border-l pl-1.5">
                    {folder.sessions.length > 0 ? (
                      <ul>{folder.sessions.map(renderRow)}</ul>
                    ) : folder.loading || !folder.footer ? (
                      <p className="px-2 py-2 text-muted-foreground text-xs">
                        {folder.loading ? text.loading : text.empty}
                      </p>
                    ) : null}
                    {folder.footer}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {groups.map(({ group, sessions: grouped }) => (
          <section key={group} aria-label={text[group]}>
            <h3 className="px-2 pt-2 pb-1 font-medium text-[11px] text-muted-foreground">
              {text[group]}
            </h3>
            <ul>{grouped.map(renderRow)}</ul>
          </section>
        ))}
        {groups.length === 0 &&
        shownFolders.length === 0 &&
        !loadingMore &&
        !searching &&
        !searchFurther ? (
          <p className="px-3 py-6 text-center text-muted-foreground text-sm">
            {needle ? text.noMatches : text.empty}
          </p>
        ) : null}
        {needle && searching && groups.length === 0 ? (
          <p className="px-3 py-6 text-center text-muted-foreground text-sm">{text.loading}</p>
        ) : null}
        {(hasMore || loadingMore) && !(needle && onQueryChange) ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-session-stop=""
            className="mt-1 w-full text-muted-foreground"
            disabled={loadingMore}
            onClick={onLoadMore}
          >
            {loadingMore ? text.loading : text.loadMore}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
