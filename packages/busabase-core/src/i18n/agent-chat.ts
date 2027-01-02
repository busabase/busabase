import type { ChatSessionLabels, ChatThinkingLabels, ChatUiLabels } from "@acp-ui/web/chat";
import type { AcpToolDetailLabels } from "@acp-ui/web/transcript";
import { fmt } from "./fmt";
import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

/**
 * The agent page's words for the chat components shared with Buda
 * (`@acp-ui/web/chat`), plus the page's own session list.
 *
 * Counts are written "Matches: 3" so no language needs plural forms.
 */
const en = {
  ui: {
    raw: "Raw",
    showRaw: "Show raw input and output",
    showFormatted: "Show formatted view",
    parameters: "Parameters",
    result: "Result",
    error: "Error",
    command: "Command",
    output: "Output",
    running: "Running…",
    commandFailed: "Command failed",
    reading: "Reading…",
    readFailed: "Read failed",
    writing: "Writing…",
    writeFailed: "Write failed",
    searching: "Searching…",
    searchFailed: "Search failed",
    listing: "Listing…",
    listingFailed: "Listing failed",
    fetching: "Fetching…",
    fetchFailed: "Fetch failed",
    empty: "Empty",
    noMatches: "No matches",
    path: "path",
    pattern: "pattern",
    glob: "file filter",
    mode: "mode",
    ignore: "ignore",
    toolResultShowMore: "Show more",
    toolResultCopyAll: "Copy all",
    toolResultCopied: "Copied",
    toolResultShowPreview: "Show preview",
    toolResultImageAlt: "Tool result image",
    imagePreview: "Image preview",
    zoomIn: "Zoom in",
    zoomOut: "Zoom out",
    resetZoom: "Reset zoom",
    close: "Close",
    copy: "Copy message",
    copied: "Copied",
    showFullMessage: "Show full message",
    collapseMessage: "Collapse",
    copyCode: "Copy code",
    send: "Send",
    stop: "Stop",
    openSource: "Open source",
  },
  counts: {
    matches: "Matches: {count}",
    entries: "Entries: {count}",
    more: "… {count} more",
    moreCharacters: "… ({count} more characters)",
    bytes: "Bytes: {count}",
    offset: "from line {count}",
    limit: "lines: {count}",
    toolResultShowing: "Showing {shown} of {total} characters",
    toolResultImageLabel: "{format} image · {size}",
  },
  kinds: {
    read: "Read",
    edit: "Edit",
    delete: "Delete",
    move: "Move",
    search: "Search",
    execute: "Shell",
    think: "Think",
    fetch: "Fetch",
    switch_mode: "Mode",
    other: "Tool",
  },
  tool: {
    command: "Command",
    path: "Path",
    query: "Query",
    pattern: "Pattern",
    url: "URL",
    input: "Input",
    output: "Output",
    error: "Error",
    raw: "Raw",
    title: "Title",
    content: "Content",
    searchResults: "Search results",
    structuredResult: "Structured result — open Raw to inspect it.",
  },
  sessions: {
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
  },
  page: {
    /** A session nothing has been sent to yet. */
    fresh: "New session",
    /** A session from before sessions had names. */
    untitled: "Session of {time}",
    switchSession: "Switch session",
    pin: "Keep the list on the left",
    unpin: "Hide the list",
    resize: "Drag to resize the session list",
    renameFailed: "Couldn't rename this session.",
    openFailed: "Couldn't start a new session.",
    retry: "Try again",
  },
};

export type AgentChatMessages = {
  [Group in keyof typeof en]: { [Key in keyof (typeof en)[Group]]: string };
};
export const agentChatMessages: Record<CoreLocale, AgentChatMessages> = localizedCopy(
  "agent-chat:agentChatMessages",
  en,
);

/** Every string the shared chat components render, in the workspace's language. */
export function agentChatUiLabels(
  { ui, counts }: AgentChatMessages,
  thinking: ChatThinkingLabels,
): ChatUiLabels {
  const count = (template: string) => (value: number) => fmt(template, { count: value });
  return {
    ...ui,
    thinking,
    matches: count(counts.matches),
    entries: count(counts.entries),
    more: count(counts.more),
    moreCharacters: count(counts.moreCharacters),
    bytes: count(counts.bytes),
    offset: count(counts.offset),
    limit: count(counts.limit),
    toolResultShowing: (shown, total) => fmt(counts.toolResultShowing, { shown, total }),
    toolResultImageLabel: (format, size) => fmt(counts.toolResultImageLabel, { format, size }),
  };
}

export const agentToolDetailLabels = ({ kinds, tool }: AgentChatMessages): AcpToolDetailLabels => ({
  ...tool,
  kinds,
});

export const agentSessionListLabels = ({ sessions }: AgentChatMessages): ChatSessionLabels =>
  sessions;
