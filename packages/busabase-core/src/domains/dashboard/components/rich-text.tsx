"use client";

import type { CommentMentionVO } from "busabase-contract/types";
import {
  markInMarkdown,
  mayBeMarkdown,
  splitMarkers,
  typedMarkdown,
} from "openlib/utils/markdown-preview";
import {
  Children,
  type ComponentProps,
  type ComponentType,
  createContext,
  isValidElement,
  type ReactNode,
  useContext,
} from "react";
import { AgentLink } from "../../people/components/agent-name";
import { PersonLink } from "../../people/components/person-name";
import { MARK_TAG } from "../helpers/markdown-plugins";
import { attachedAssetId } from "../utils/attached-files";
import { AttachedFileLink } from "./attached-file-link";
import { mdComponents } from "./field-preview";
import { LazyStreamdown } from "./lazy-streamdown";

interface MentionedWords {
  mention: CommentMentionVO;
  text: string;
}

const Mentions = createContext<readonly MentionedWords[]>([]);

/**
 * One mention chip, rendered from the persisted span — never from a regex over
 * the stored text. That is the whole reason mentions are structured: an agent
 * catalog name like "Claude Code" contains a space and collides with prose, so
 * "ask claude code about this" must render as ordinary words.
 */
function MentionChip({ mention: { label, targetId, type }, text }: MentionedWords) {
  const isAgent = type === "agent";
  return (
    <span
      className={`rounded px-0.5 font-medium ${
        isAgent ? "bg-ai/17 text-ai-strong dark:text-ai-soft" : "bg-primary/10 text-primary"
      }`}
      data-mention={type}
    >
      {isAgent ? (
        <AgentLink agent={{ name: label, slug: targetId }} className="no-underline!">
          {text}
        </AgentLink>
      ) : (
        <PersonLink className="no-underline!" person={{ id: targetId, name: label }}>
          {text}
        </PersonLink>
      )}
    </span>
  );
}

function MentionAt({ index }: { index?: unknown }) {
  const mentioned = useContext(Mentions)[Number(index)];
  return mentioned ? <MentionChip {...mentioned} /> : null;
}

/** What a link says, without the marks inside it. */
const wordsOf = (node: ReactNode): string =>
  Children.toArray(node)
    .map((part) =>
      isValidElement<{ children?: ReactNode }>(part) ? wordsOf(part.props.children) : String(part),
    )
    .join("");

interface LinkProps {
  children?: ReactNode;
  href?: string;
}

const OrdinaryLink = mdComponents.a as ComponentType<LinkProps>;

/** A file that somebody added looks like one, not like an address. */
function LinkOrFile({ children, href }: LinkProps) {
  const assetId = attachedAssetId(href ?? "");
  return assetId ? (
    <AttachedFileLink assetId={assetId} name={wordsOf(children)} />
  ) : (
    <OrdinaryLink href={href}>{children}</OrdinaryLink>
  );
}

/** Words between other things on a page: headings stay small, and the size is that of the place. */
const COMPONENTS = {
  ...mdComponents,
  a: LinkOrFile,
  h1: mdComponents.h3,
  h2: mdComponents.h4,
  h3: mdComponents.h5,
  h4: mdComponents.h5,
  p: ({ children }: { children?: ReactNode }) => <p className="mb-2 last:mb-0">{children}</p>,
  li: ({ children }: { children?: ReactNode }) => <li>{children}</li>,
  blockquote: ({ children }: { children?: ReactNode }) => (
    <blockquote className="my-1 border-muted-foreground/30 border-l-2 pl-2.5 text-muted-foreground">
      {children}
    </blockquote>
  ),
  [MARK_TAG]: MentionAt,
} as ComponentProps<typeof LazyStreamdown>["components"];

interface Props {
  /** Markdown, or what somebody typed into a box without thinking of any. */
  children: string;
  className?: string;
  mentions?: readonly CommentMentionVO[];
}

/**
 * What somebody wrote for others to read: a comment, a brief, the reason for a
 * change. A text without any Markdown looks as it was typed.
 *
 * Where there is room for one line only, `markdownOneLine` says the same.
 */
export function RichText({ children, className = "text-sm leading-6", mentions = [] }: Props) {
  const marked = markInMarkdown(children, mentions);
  const mentioned = mentions.map((mention) => ({
    mention,
    text: children.slice(mention.start, mention.end),
  }));
  const asTyped = (
    <div className="whitespace-pre-wrap">
      {splitMarkers(marked).map((part, index) =>
        typeof part === "string" ? (
          part
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text never move.
          <MentionAt index={part} key={index} />
        ),
      )}
    </div>
  );
  return (
    <Mentions.Provider value={mentioned}>
      <div className={`min-w-0 break-words [word-break:break-word] ${className}`}>
        {mayBeMarkdown(children) ? (
          <div className="[&_a]:underline [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
            <LazyStreamdown components={COMPONENTS} fallback={asTyped} isTyped mode="static">
              {typedMarkdown(marked)}
            </LazyStreamdown>
          </div>
        ) : (
          asTyped
        )}
      </div>
    </Mentions.Provider>
  );
}
