"use client";

import type { Response } from "kui/ai-elements/response";
import { Popover, PopoverContent, PopoverTrigger } from "kui/popover";
import { type ComponentProps, type ReactNode, useMemo } from "react";
import { defaultRehypePlugins, defaultRemarkPlugins } from "streamdown";
import {
  CHAT_CITATION_TAG,
  type ChatCitation,
  chatCitationRehypePlugin,
  chatCitationRemarkPlugin,
  hasInternalCitationSyntax,
} from "./citation-markdown";
import { useChatUi } from "./labels";

type MarkdownProps = ComponentProps<typeof Response>;

/** Opens a source outside the page, e.g. in the system browser of a desktop app. */
export type ChatSourceOpener = (url: string) => void | Promise<void>;

function CitationSourceLink({
  citation,
  onOpenSource,
}: {
  citation: ChatCitation;
  onOpenSource?: ChatSourceOpener;
}) {
  const { hostname } = new URL(citation.url);
  return (
    <a
      href={citation.url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-block max-w-full break-words text-primary underline decoration-primary/30 underline-offset-2"
      onClick={
        onOpenSource
          ? (event) => {
              event.preventDefault();
              void Promise.resolve(onOpenSource(citation.url)).catch((error) => {
                console.error("[ChatCitation] Failed to open source:", error);
              });
            }
          : undefined
      }
    >
      {citation.title || hostname}
      <span className="ml-1 text-muted-foreground">· {hostname}</span>
    </a>
  );
}

/** One source per entry: the same page cited twice is still one source. */
function distinctSources(citations: readonly ChatCitation[]): ChatCitation[] {
  const ids = new Set<string>();
  const urls = new Set<string>();
  return citations.filter(({ sourceId, url }) => {
    if (ids.has(sourceId) || urls.has(url)) return false;
    ids.add(sourceId);
    urls.add(url);
    return true;
  });
}

/**
 * A claim's source, in the sentence it supports. A bare `[1]` becomes a pill
 * with the article's title; cited prose stays as written, underlined. Either
 * way a click shows where it came from.
 */
export function ChatCitationPill({
  citation,
  groupedCitations,
  children,
  onOpenSource,
}: {
  citation: ChatCitation;
  /** Neighbouring markers shown as one pill, this one first. */
  groupedCitations?: readonly ChatCitation[];
  children: ReactNode;
  onOpenSource?: ChatSourceOpener;
}) {
  const { openSource } = useChatUi().labels;
  const sources = distinctSources(groupedCitations?.length ? groupedCitations : [citation]);
  const remaining = sources.length - 1;
  const title = citation.title.trim();
  // Providers send the source URL when they have no article title.
  const articleTitle = !title || /^https?:\/\/\S+$/i.test(title) ? openSource : title;
  const markerText =
    typeof children === "string"
      ? children
      : Array.isArray(children) && children.every((child) => typeof child === "string")
        ? children.join("")
        : undefined;
  const isMarker =
    Boolean(groupedCitations?.length) || (markerText !== undefined && /^\[\d+\]$/.test(markerText));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={
            isMarker
              ? `${articleTitle === openSource ? openSource : `${openSource}: ${articleTitle}`}${remaining > 0 ? ` +${remaining}` : ""}`
              : undefined
          }
          className={
            isMarker
              ? "mx-0.5 inline-flex max-w-[min(14rem,70vw)] align-middle rounded-full bg-muted px-2 py-0.5 text-xs font-medium leading-4 text-muted-foreground hover:bg-muted/80 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              : "inline rounded bg-primary/5 px-0.5 text-primary underline decoration-primary/30 underline-offset-2 hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-ring"
          }
          data-answer-citation=""
          data-answer-citation-marker={isMarker && citation.generatedMarker ? "" : undefined}
        >
          {isMarker ? (
            <>
              <span className="truncate">{articleTitle}</span>
              {remaining > 0 ? <span className="ml-1 shrink-0">+{remaining}</span> : null}
            </>
          ) : (
            children
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="max-h-[min(24rem,60vh)] w-72 overflow-y-auto p-3 text-sm"
        align="start"
      >
        {sources.length > 1 ? (
          <ul className="space-y-3">
            {sources.map((source) => (
              <li key={source.sourceId}>
                <CitationSourceLink citation={source} onOpenSource={onOpenSource} />
              </li>
            ))}
          </ul>
        ) : (
          <CitationSourceLink citation={citation} onOpenSource={onOpenSource} />
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * What a Markdown renderer needs to show citations: spread `props`, set `key`,
 * and add `components` to its own.
 */
export function useChatCitations({
  content,
  citations,
  enabled = Boolean(citations?.length),
  streaming = false,
  onOpenSource,
  remarkPlugins,
}: {
  content: string;
  citations?: readonly ChatCitation[];
  /** Also clean reserved provider markers out of text that cites nothing. */
  enabled?: boolean;
  streaming?: boolean;
  onOpenSource?: ChatSourceOpener;
  /** The host's own plugins, kept next to the citation ones. */
  remarkPlugins?: MarkdownProps["remarkPlugins"];
}): {
  key: string;
  /** Offsets count from the start of the text, so it must be parsed as a whole. */
  wholeText: boolean;
  props: Pick<MarkdownProps, "rehypePlugins" | "remarkPlugins">;
  components: NonNullable<MarkdownProps["components"]>;
} {
  const hasCitations = Boolean(citations?.length);
  const wholeText = hasCitations || (enabled && hasInternalCitationSyntax(content));
  const rehypePlugins = useMemo<MarkdownProps["rehypePlugins"]>(
    () =>
      enabled || hasCitations
        ? [
            ...Object.values(defaultRehypePlugins),
            [
              chatCitationRehypePlugin,
              {
                content,
                citations: citations ?? [],
                hideInternalMarkers: enabled,
                streaming,
              },
            ],
          ]
        : undefined,
    [content, citations, enabled, hasCitations, streaming],
  );
  const allRemarkPlugins = useMemo<MarkdownProps["remarkPlugins"]>(
    () =>
      wholeText || remarkPlugins?.length
        ? [
            ...Object.values(defaultRemarkPlugins),
            ...(wholeText ? [chatCitationRemarkPlugin] : []),
            ...(remarkPlugins ?? []),
          ]
        : undefined,
    [wholeText, remarkPlugins],
  );
  const components = useMemo<NonNullable<MarkdownProps["components"]>>(
    () => ({
      [CHAT_CITATION_TAG]: ({ children, ...props }: Record<string, unknown>) => {
        const at = (index: number) => (Number.isInteger(index) ? citations?.[index] : undefined);
        const citation = at(Number(props["data-citation-index"]));
        const group = String(props["data-citation-indices"] ?? "")
          .split(",")
          .filter(Boolean)
          .flatMap((index) => at(Number(index)) ?? [])
          .filter((source) => source.generatedMarker);
        return citation ? (
          <ChatCitationPill
            citation={citation}
            groupedCitations={group.length > 1 ? group : undefined}
            onOpenSource={onOpenSource}
          >
            {children as ReactNode}
          </ChatCitationPill>
        ) : (
          (children as ReactNode)
        );
      },
    }),
    [citations, onOpenSource],
  );
  return {
    key: hasCitations ? JSON.stringify(citations) : "plain",
    wholeText,
    props: { rehypePlugins, remarkPlugins: allRemarkPlugins },
    components,
  };
}
