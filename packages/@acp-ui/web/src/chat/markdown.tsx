"use client";

import { Response } from "kui/ai-elements/response";
import { Button } from "kui/button";
import { cn } from "kui/utils";
import { CheckIcon, CopyIcon } from "lucide-react";
import { type ComponentProps, createElement, type ReactNode, useRef, useState } from "react";
import type { ChatCitation } from "./citation-markdown";
import { useChatCitations } from "./citation-pill";
import { useChatUi } from "./labels";

/** Streamdown's component map, reached through kui so there is one copy of the engine. */
export type ChatMarkdownComponents = NonNullable<ComponentProps<typeof Response>["components"]>;

type HeadingTag = "h1" | "h2" | "h3" | "h4" | "h5" | "h6";

const headingClasses: Record<HeadingTag, string> = {
  h1: "text-2xl font-semibold mb-2 mt-6 first:mt-0",
  h2: "text-xl font-semibold mb-2 mt-5 first:mt-0",
  h3: "text-lg font-semibold mb-1.5 mt-4 first:mt-0",
  h4: "text-base font-semibold mb-1.5 mt-4 first:mt-0",
  h5: "text-sm font-semibold mb-1.5 mt-3 first:mt-0",
  h6: "text-xs font-semibold uppercase text-muted-foreground mb-1.5 mt-3 first:mt-0",
};

/** Heading renderers, optionally shifted down (1 renders `#` as h2). */
export function chatMarkdownHeadings(offset = 0): Pick<ChatMarkdownComponents, HeadingTag> {
  const heading = (level: number) => {
    const tag = `h${Math.min(6, Math.max(1, level + offset))}` as HeadingTag;
    return ({ children }: { children?: ReactNode }) =>
      createElement(tag, { className: headingClasses[tag] }, children);
  };
  return {
    h1: heading(1),
    h2: heading(2),
    h3: heading(3),
    h4: heading(4),
    h5: heading(5),
    h6: heading(6),
  };
}

function CodeCopyButton({ getText }: { getText: () => string }) {
  const { labels } = useChatUi();
  const [copied, setCopied] = useState(false);
  const label = copied ? labels.copied : labels.copyCode;
  return (
    <Button
      type="button"
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(getText());
          setCopied(true);
          setTimeout(() => setCopied(false), 2_000);
        } catch {
          // Clipboard unavailable: leave the button as it was.
        }
      }}
      className="absolute top-2 right-2 z-10 h-7 w-7 border border-border/50 bg-background/80 p-0 opacity-0 shadow-sm backdrop-blur-sm transition-opacity hover:bg-background focus-visible:opacity-100 group-hover/code:opacity-100 [@media(hover:none)]:opacity-60"
      size="sm"
      variant="ghost"
    >
      {copied ? (
        <CheckIcon className="h-3.5 w-3.5 text-primary" />
      ) : (
        <CopyIcon className="h-3.5 w-3.5" />
      )}
    </Button>
  );
}

function CodeFence({ children, className: _className, ...props }: ComponentProps<"pre">) {
  const ref = useRef<HTMLPreElement>(null);
  const child = children as { props?: { className?: string } } | undefined;
  const language = /language-(\w+)/.exec(child?.props?.className ?? "")?.[1];
  return (
    <div className="group/code relative my-2.5">
      {language ? (
        <div className="absolute top-2 left-3 font-medium text-[11px] text-muted-foreground/60 uppercase tracking-wide">
          {language}
        </div>
      ) : null}
      <CodeCopyButton getText={() => ref.current?.textContent || ""} />
      <pre
        ref={ref}
        {...props}
        className="overflow-x-auto rounded-xl border border-foreground/10 bg-foreground/[0.04] p-4 pt-8 text-[13px] leading-6 dark:bg-foreground/[0.08] [&>code]:border-0 [&>code]:bg-transparent [&>code]:p-0"
      >
        {children}
      </pre>
    </div>
  );
}

export const chatInlineCodeClass =
  "rounded-md border border-foreground/10 bg-foreground/[0.06] px-1.5 py-0.5 text-[0.875em] dark:bg-foreground/[0.1]";

/**
 * How prose looks in every chat: spacing, list markers, tables, quotes and code
 * fences. Links, images and citations stay with the product, which spreads its
 * own over these.
 */
export const chatMarkdownComponents: ChatMarkdownComponents = {
  pre: ({ node: _node, ...props }) => <CodeFence {...(props as ComponentProps<"pre">)} />,
  p: ({ children }) => (
    <p className="mb-2.5 whitespace-pre-wrap leading-7 last:mb-0">{children as ReactNode}</p>
  ),
  // `ml-6` keeps the markers inside the message: resets zero the list padding, and
  // an outside marker with nowhere to sit is clipped by the bubble.
  ul: ({ children, node: _node, ...props }) => (
    <ul
      {...props}
      className="mb-2.5 ml-6 list-disc space-y-1 [&>li::marker]:text-primary/60 [&>li]:relative [&>li]:pl-2"
    >
      {children as ReactNode}
    </ul>
  ),
  ol: ({ children, node: _node, ...props }) => (
    <ol
      {...props}
      className="mb-2.5 ml-6 list-decimal space-y-1 [&>li::marker]:font-semibold [&>li::marker]:text-primary/60 [&>li]:relative [&>li]:pl-2"
    >
      {children as ReactNode}
    </ol>
  ),
  li: ({ children, node: _node, ...props }) => (
    <li {...props} className="text-sm leading-6 [&>p]:mb-0 [&>p]:leading-6">
      {children as ReactNode}
    </li>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-2.5 rounded-r-lg border-primary/30 border-l-4 bg-primary/5 py-2.5 pr-4 pl-4 text-foreground/80 italic">
      {children as ReactNode}
    </blockquote>
  ),
  table: ({ children }) => (
    <div className="my-2.5 overflow-x-auto rounded-lg border border-border">
      <table className="min-w-full text-sm">{children as ReactNode}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-muted/50">{children as ReactNode}</thead>,
  th: ({ children }) => (
    <th className="border-border border-b px-4 py-2 text-left font-semibold">
      {children as ReactNode}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-border border-b px-4 py-2">{children as ReactNode}</td>
  ),
  hr: () => <hr className="my-3 border-border" />,
  strong: ({ children }) => (
    <strong className="font-semibold text-foreground">{children as ReactNode}</strong>
  ),
  em: ({ children }) => <em className="text-foreground/90 italic">{children as ReactNode}</em>,
};

const defaultComponents: ChatMarkdownComponents = {
  ...chatMarkdownComponents,
  ...chatMarkdownHeadings(),
  code: ({ className, children, node: _node, ...props }) => (
    <code {...props} className={(className as string | undefined) || chatInlineCodeClass}>
      {children as ReactNode}
    </code>
  ),
};

export interface ChatProseProps {
  children: string;
  className?: string;
  /** Sources cited in this exact text. */
  citations?: readonly ChatCitation[];
}

/** Chat prose with the shared look, for hosts without their own link or image handling. */
export function ChatProse({ children, className, citations }: ChatProseProps) {
  const cited = useChatCitations({ content: children, citations, enabled: true });
  return (
    <div className={cn("break-words text-[15px] leading-7", className)}>
      <Response
        key={cited.key}
        components={{ ...defaultComponents, ...cited.components }}
        mode={cited.wholeText ? "static" : undefined}
        parseIncompleteMarkdown={!cited.wholeText}
        {...cited.props}
      >
        {children}
      </Response>
    </div>
  );
}
