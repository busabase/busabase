"use client";

import { CodeBlock, highlightCode } from "kui/ai-elements/code-block";
import { cn } from "kui/utils";
import { CheckIcon, CopyIcon, ImageIcon } from "lucide-react";
import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { isValidElement, useEffect, useMemo, useState } from "react";
import { ChatImageLightbox } from "./image-lightbox";
import { useChatUi } from "./labels";
import {
  extractToolResultMedia,
  formatByteSize,
  INITIAL_PREVIEW_CHARS,
  MAX_AUTO_PREVIEW_IMAGE_BYTES,
  nextPreviewLimit,
  shouldHighlight,
  sliceForPreview,
  stringifyForDisplay,
  type ToolResultImage,
  type ToolResultMedia,
} from "./tool-output-preview";

type Language = ComponentProps<typeof CodeBlock>["language"];
type TokenizedCode = NonNullable<ReturnType<typeof highlightCode>>;

// eslint-disable-next-line no-bitwise
const isItalic = (fontStyle: number | undefined) => Boolean(fontStyle && fontStyle & 1);
// eslint-disable-next-line no-bitwise
const isBold = (fontStyle: number | undefined) => Boolean(fontStyle && fontStyle & 2);
// eslint-disable-next-line no-bitwise
const isUnderline = (fontStyle: number | undefined) => Boolean(fontStyle && fontStyle & 4);

interface HighlightedCodeProps {
  code: string;
  language: Language;
  className?: string;
}

function HighlightedCode({ code, language, className }: HighlightedCodeProps) {
  const [tokenized, setTokenized] = useState<TokenizedCode | null>(() =>
    highlightCode(code, language),
  );

  useEffect(() => {
    let cancelled = false;
    setTokenized(highlightCode(code, language));
    highlightCode(code, language, (result) => {
      if (!cancelled) {
        setTokenized(result);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [code, language]);

  const baseClass = cn(
    "whitespace-pre-wrap break-words p-3 text-xs leading-relaxed font-mono m-0",
    className,
  );

  if (!tokenized) {
    return <pre className={baseClass}>{code}</pre>;
  }

  return (
    <pre
      className={cn(baseClass, "dark:!text-[var(--shiki-dark)]")}
      style={{ color: tokenized.fg }}
    >
      {tokenized.tokens.map((line, lineIdx) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: line order is stable
        <span className="block" key={`line-${lineIdx}`}>
          {line.length === 0
            ? "\n"
            : line.map((token, tokenIdx) => (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: token order is stable
                  key={`token-${lineIdx}-${tokenIdx}`}
                  className="dark:!text-[var(--shiki-dark)]"
                  style={
                    {
                      backgroundColor: token.bgColor,
                      color: token.color,
                      fontStyle: isItalic(token.fontStyle) ? "italic" : undefined,
                      fontWeight: isBold(token.fontStyle) ? "bold" : undefined,
                      textDecoration: isUnderline(token.fontStyle) ? "underline" : undefined,
                      ...token.htmlStyle,
                    } as CSSProperties
                  }
                >
                  {token.content}
                </span>
              ))}
        </span>
      ))}
    </pre>
  );
}

function CopyAllButton({ text }: { text: string }) {
  const { labels } = useChatUi();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      onClick={async (event) => {
        event.preventDefault();
        event.stopPropagation();
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
        } catch {
          // Clipboard unavailable (permissions / insecure context) — nothing to do.
        }
      }}
      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors hover:bg-muted hover:text-foreground"
    >
      {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
      {copied ? labels.toolResultCopied : labels.toolResultCopyAll}
    </button>
  );
}

/**
 * Plain-text view for payloads too big to syntax-highlight. Renders a bounded
 * slice (never more than MAX_PREVIEW_CHARS) with "Show more" and "Copy all",
 * so a multi-megabyte tool result cannot stall the main thread or the layout.
 */
function LargeTextPreview({ text, className }: { text: string; className?: string }) {
  const { labels, locale } = useChatUi();
  const [limit, setLimit] = useState(INITIAL_PREVIEW_CHARS);
  const slice = sliceForPreview(text, limit);
  const formatNumber = (value: number) => value.toLocaleString(locale);

  return (
    <div
      className={cn("overflow-hidden rounded-md border bg-card", className)}
      data-tool-large-text="true"
    >
      <pre className="acp-chat-scrollbar m-0 max-h-96 overflow-auto whitespace-pre-wrap break-all p-3 text-xs leading-relaxed text-foreground">
        {slice.visible}
      </pre>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t px-3 py-1.5 text-[11px] text-muted-foreground">
        <span>
          {labels.toolResultShowing(formatNumber(slice.visible.length), formatNumber(text.length))}
        </span>
        {slice.canShowMore && (
          <button
            type="button"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setLimit(nextPreviewLimit);
            }}
            className="rounded px-1.5 py-0.5 font-medium transition-colors hover:bg-muted hover:text-foreground"
          >
            {labels.toolResultShowMore}
          </button>
        )}
        <CopyAllButton text={text} />
      </div>
    </div>
  );
}

/** Syntax-highlighted block for normal payloads, plain bounded preview for huge ones. */
function ToolCodeBlock({ code, language }: { code: string; language: Language }) {
  if (!shouldHighlight(code)) return <LargeTextPreview text={code} />;
  return (
    <CodeBlock
      code={code}
      language={language}
      className="acp-chat-scrollbar border-none [&_pre]:!bg-card"
    />
  );
}

function ToolResultImagePreview({
  image,
  index,
  onOpen,
}: {
  image: ToolResultImage;
  index: number;
  onOpen: (src: string) => void;
}) {
  const { labels, locale } = useChatUi();
  // Very large images wait for an explicit click before being decoded.
  const [revealed, setRevealed] = useState(image.byteLength <= MAX_AUTO_PREVIEW_IMAGE_BYTES);
  const src = useMemo(() => `data:${image.mimeType};base64,${image.data}`, [image]);
  const format = image.mimeType.replace(/^image\//, "").toUpperCase();
  const label = labels.toolResultImageLabel(format, formatByteSize(image.byteLength, locale));

  return (
    <figure className="m-0 w-fit max-w-full space-y-1" data-tool-result-image={index}>
      {revealed ? (
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onOpen(src);
          }}
          className="block max-w-full cursor-zoom-in overflow-hidden rounded-md border bg-card transition-opacity hover:opacity-90"
          aria-label={label}
        >
          <img
            src={src}
            alt={label}
            loading="lazy"
            decoding="async"
            className="block max-h-64 max-w-full object-contain"
          />
        </button>
      ) : (
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setRevealed(true);
          }}
          className="inline-flex items-center gap-2 rounded-md border bg-card px-3 py-2 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <ImageIcon className="size-4" />
          {labels.toolResultShowPreview}
        </button>
      )}
      <figcaption className="text-[11px] text-muted-foreground">{label}</figcaption>
    </figure>
  );
}

/** Images (and any accompanying text) returned as MCP-style content blocks. */
function ToolResultMediaView({ media }: { media: ToolResultMedia }) {
  const { labels } = useChatUi();
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {media.images.map((image, index) => (
          <ToolResultImagePreview
            // biome-ignore lint/suspicious/noArrayIndexKey: content block order is stable
            key={index}
            image={image}
            index={index}
            onOpen={setLightboxSrc}
          />
        ))}
      </div>
      {media.texts.map((text, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: content block order is stable
        <ToolCodeBlock key={index} code={text} language="bash" />
      ))}
      <ChatImageLightbox
        src={lightboxSrc ?? ""}
        alt={labels.toolResultImageAlt}
        open={lightboxSrc !== null}
        onOpenChange={(open) => {
          if (!open) setLightboxSrc(null);
        }}
      />
    </div>
  );
}

export interface ChatToolInputCardProps {
  input: unknown;
  /** Heading; "Parameters" by default. */
  label?: string;
  className?: string;
}

/** Any payload, exactly as sent: strings verbatim, everything else as bounded JSON. */
export function ChatToolInputCard({ input, label, className }: ChatToolInputCardProps) {
  const { labels } = useChatUi();
  const json = useMemo(
    () => (typeof input === "string" && input !== "" ? input : stringifyForDisplay(input)),
    [input],
  );

  return (
    <div className={cn("space-y-2 overflow-hidden", className)}>
      <h4 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
        {label ?? labels.parameters}
      </h4>
      {shouldHighlight(json) ? (
        <div className="rounded-md overflow-hidden acp-chat-scrollbar">
          <HighlightedCode className="bg-card" code={json} language="json" />
        </div>
      ) : (
        <LargeTextPreview text={json} />
      )}
    </div>
  );
}

export interface ChatToolOutputCardProps {
  output: unknown;
  errorText?: string;
  className?: string;
}

export function ChatToolOutputCard({ output, errorText, className }: ChatToolOutputCardProps) {
  const { labels } = useChatUi();
  // Derive the display form once per output: a tool result can be megabytes
  // (e.g. an MCP `export_shape` PNG serialized as base64 JSON), and re-running
  // JSON work on every streaming re-render would add up.
  const media = useMemo(
    () => (errorText ? null : extractToolResultMedia(output)),
    [output, errorText],
  );
  const text = useMemo(() => {
    if (errorText || media || isValidElement(output)) return null;
    return typeof output === "string" ? output : stringifyForDisplay(output);
  }, [output, errorText, media]);

  if (!(output || errorText)) {
    return null;
  }

  const isError = !!errorText;

  return (
    <div className={cn("space-y-2", className)}>
      <h4
        className={cn(
          "font-medium text-xs uppercase tracking-wide",
          isError ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {isError ? labels.error : labels.result}
      </h4>
      {isError ? (
        shouldHighlight(errorText) ? (
          <div className="rounded-md p-3 text-xs leading-relaxed bg-card text-foreground border border-l-2 border-l-destructive overflow-hidden">
            <div className="whitespace-pre-wrap break-words">{errorText}</div>
          </div>
        ) : (
          <LargeTextPreview text={errorText} className="border-l-2 border-l-destructive" />
        )
      ) : media ? (
        <ToolResultMediaView media={media} />
      ) : isValidElement(output) ? (
        <div className="rounded-md bg-card border text-foreground overflow-hidden p-3 text-xs leading-relaxed">
          {output as ReactNode}
        </div>
      ) : (
        <ToolCodeBlock code={text ?? ""} language={typeof output === "string" ? "bash" : "json"} />
      )}
    </div>
  );
}
