"use client";

import { createContext, type ReactNode, useContext, useMemo } from "react";
import type { ChatThinkingLabels } from "./thinking";

/**
 * Every string the shared chat components render.
 *
 * This package has no i18n of its own: English lives here, and a product passes
 * its translations once through {@link ChatUiProvider} instead of threading
 * them through each row, card and message.
 */
export interface ChatUiLabels {
  // Tool rows and their bodies
  raw: string;
  showRaw: string;
  showFormatted: string;
  parameters: string;
  result: string;
  error: string;
  command: string;
  output: string;
  running: string;
  commandFailed: string;
  reading: string;
  readFailed: string;
  writing: string;
  writeFailed: string;
  searching: string;
  searchFailed: string;
  listing: string;
  listingFailed: string;
  fetching: string;
  fetchFailed: string;
  empty: string;
  noMatches: string;
  matches: (count: number) => string;
  entries: (count: number) => string;
  more: (count: number) => string;
  moreCharacters: (count: number) => string;
  bytes: (count: number) => string;
  offset: (value: number) => string;
  limit: (value: number) => string;
  path: string;
  pattern: string;
  glob: string;
  mode: string;
  ignore: string;
  // Long results and images
  /** Reveal more of a long tool result that is shown truncated. */
  toolResultShowMore: string;
  /** Copy the complete tool result to the clipboard. */
  toolResultCopyAll: string;
  /** Confirmation shown briefly after "copy all". */
  toolResultCopied: string;
  /** Decode and show a very large image result on demand. */
  toolResultShowPreview: string;
  /** Truncation notice under a long tool result; both numbers are pre-formatted. */
  toolResultShowing: (shown: string, total: string) => string;
  /** Caption / accessible name of an image tool result, e.g. "PNG image · 2.2 MB". */
  toolResultImageLabel: (format: string, size: string) => string;
  /** Accessible name of the enlarged image dialog. */
  toolResultImageAlt: string;
  imagePreview: string;
  zoomIn: string;
  zoomOut: string;
  resetZoom: string;
  close: string;
  // Messages
  copy: string;
  copied: string;
  showFullMessage: string;
  collapseMessage: string;
  copyCode: string;
  send: string;
  stop: string;
  /** Names a cited source that has no title of its own. */
  openSource: string;
  /** The line over the agent's thoughts. */
  thinking: ChatThinkingLabels;
}

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

export const DEFAULT_CHAT_UI_LABELS: ChatUiLabels = {
  raw: "Raw",
  showRaw: "Show raw input/output",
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
  matches: (n) => `${n} ${plural(n, "match", "matches")}`,
  entries: (n) => `${n} ${plural(n, "entry", "entries")}`,
  more: (n) => `… ${n} more`,
  moreCharacters: (n) => `… (${n} more characters)`,
  bytes: (n) => `${n} bytes`,
  offset: (n) => `offset ${n}`,
  limit: (n) => `limit ${n}`,
  path: "path",
  pattern: "pattern",
  glob: "glob",
  mode: "mode",
  ignore: "ignore",
  toolResultShowMore: "Show more",
  toolResultCopyAll: "Copy all",
  toolResultCopied: "Copied",
  toolResultShowPreview: "Show preview",
  toolResultShowing: (shown, total) => `Showing ${shown} of ${total} characters`,
  toolResultImageLabel: (format, size) => `${format} image · ${size}`,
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
  send: "Submit",
  stop: "Stop",
  openSource: "Open source",
  thinking: {
    thinking: "Thinking…",
    brief: "Thought for a few seconds",
    duration: (n) => `Thought for ${n} ${plural(n, "second", "seconds")}`,
  },
};

interface ChatUiContextValue {
  labels: ChatUiLabels;
  /** BCP 47 tag used for numbers and relative times. */
  locale: string | undefined;
}

const ChatUiContext = createContext<ChatUiContextValue>({
  labels: DEFAULT_CHAT_UI_LABELS,
  locale: undefined,
});

/** Localizes the shared chat components below it. Nested providers merge. */
export function ChatUiProvider({
  labels,
  locale,
  children,
}: {
  labels?: Partial<ChatUiLabels>;
  locale?: string;
  children: ReactNode;
}) {
  const parent = useContext(ChatUiContext);
  const value = useMemo(
    () => ({ labels: { ...parent.labels, ...labels }, locale: locale ?? parent.locale }),
    [parent, labels, locale],
  );
  return <ChatUiContext.Provider value={value}>{children}</ChatUiContext.Provider>;
}

export function useChatUi(): ChatUiContextValue {
  return useContext(ChatUiContext);
}
