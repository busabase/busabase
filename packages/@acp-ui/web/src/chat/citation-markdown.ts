/**
 * Citations inside an answer, without any UI: where they sit in the Markdown,
 * and how the text reads once their machine markers are gone.
 *
 * Kept free of React so servers and native apps can use it too; the pill that
 * readers click is in `./citation-pill`.
 */
import { fromMarkdown } from "mdast-util-from-markdown";
import { decodeString } from "micromark-util-decode-string";

/** The element the rehype plugin emits; hosts map it to {@link ChatCitationPill}. */
export const CHAT_CITATION_TAG = "chat-citation";

/** One cited range. Offsets are UTF-16 indexes into the Markdown source. */
export interface ChatCitation {
  start: number;
  end: number;
  url: string;
  title: string;
  sourceId: string;
  /** A numeric placeholder emitted by the explicit-source marker adapter. */
  generatedMarker?: boolean;
}

interface MarkdownNode {
  type: string;
  tagName?: string;
  value?: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: MarkdownNode[];
  properties?: Record<string, unknown>;
  spread?: boolean;
  data?: { hName?: string };
}

/** Copy projection only; persisted answer text and annotation offsets stay unchanged. */
export function chatCitationCopyText(
  source: string,
  citations: readonly ChatCitation[] = [],
): string {
  const generated = citations.filter((citation) => citation.generatedMarker);
  const replacements: Array<{ start: number; end: number; text: string }> = [];
  type CopyNode = Pick<MarkdownNode, "type" | "position"> & { children?: readonly CopyNode[] };
  const visit = (node: CopyNode) => {
    if (["code", "inlineCode", "link", "linkReference", "definition", "html"].includes(node.type)) {
      return;
    }
    if (node.type === "text") {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined) return;
      const raw = source.slice(start, end);
      const ranges = generated.filter(
        (citation) =>
          citation.start >= start &&
          citation.end <= end &&
          // A bracket escaped as literal Markdown is not a generated control.
          (source.slice(0, citation.start).match(/\\+$/)?.[0].length ?? 0) % 2 === 0,
      );
      const merged: Array<{ start: number; end: number }> = [];
      for (const citation of ranges) {
        const previous = merged.at(-1);
        if (previous?.end === citation.start) previous.end = citation.end;
        else merged.push({ start: citation.start, end: citation.end });
      }
      let cursor = start;
      let text = "";
      for (const range of merged) {
        let from = range.start;
        // Remove only the marker's single separating space when its other side
        // already supplies a boundary. Never normalize prose or code whitespace.
        if (
          from > cursor &&
          source[from - 1] === " " &&
          source[from - 2] !== " " &&
          (range.end === source.length || /[\s、，。；：！？,.!?;:]/.test(source[range.end]))
        ) {
          from--;
        }
        text += source.slice(cursor, from);
        cursor = range.end;
      }
      text += source.slice(cursor, end);
      text = hideInternalCitationMarkers(text);
      if (text !== raw) replacements.push({ start, end, text });
      return;
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(fromMarkdown(source));
  let copied = "";
  let cursor = 0;
  for (const replacement of replacements) {
    copied += source.slice(cursor, replacement.start) + replacement.text;
    cursor = replacement.end;
  }
  return copied + source.slice(cursor);
}

/** Tight-list paragraph unwrapping merges text and drops source positions. */
export function chatCitationRemarkPlugin() {
  return (tree: MarkdownNode) => {
    const visit = (node: MarkdownNode) => {
      if (node.type === "listItem" && !node.spread) {
        for (const child of node.children ?? []) {
          if (child.type === "paragraph") child.data = { ...child.data, hName: "span" };
        }
      }
      for (const child of node.children ?? []) visit(child);
    };
    visit(tree);
  };
}

/** Runs after raw HTML sanitization. Model-authored HTML cannot create this tag. */
// Keep input in serializable plugin options: Streamdown caches processors by
// plugin name + options, so a closure would reuse another message's offsets.
export function chatCitationRehypePlugin({
  content,
  citations,
  hideInternalMarkers = false,
  tagName = CHAT_CITATION_TAG,
}: {
  content: string;
  citations: readonly ChatCitation[];
  hideInternalMarkers?: boolean;
  /** For hosts that draw citations themselves under another element name. */
  tagName?: string;
  streaming?: boolean;
}) {
  return (tree: MarkdownNode) => {
    const visit = (parent: MarkdownNode) => {
      if (
        ["a", "code", "pre", "script", "style", "textarea", tagName].includes(parent.tagName ?? "")
      )
        return;
      if (!parent.children) return;
      parent.children = parent.children.flatMap((node): MarkdownNode[] => {
        if (node.type !== "text") {
          // A Markdown reference definition can turn the emitted `[1]` marker
          // into an anchor with a different URL. When its *complete* source
          // range is annotation-bound, the validated annotation owns the target.
          // Keep ordinary/partially overlapping links and code labels unchanged.
          if (node.tagName === "a" && node.children?.every((child) => child.type === "text")) {
            const index = citations.findIndex(
              (citation) =>
                citation.start === node.position?.start.offset &&
                citation.end === node.position?.end.offset,
            );
            if (index !== -1) {
              const marker = content.slice(citations[index].start, citations[index].end);
              return [
                {
                  type: "element",
                  tagName,
                  properties: { "data-citation-index": String(index) },
                  children: /^\[\d+\]$/.test(marker)
                    ? [{ type: "text", value: marker }]
                    : node.children,
                },
              ];
            }
          }
          visit(node);
          return [node];
        }
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        // rehype-raw can merge a generated hard-break newline with the next
        // prose node and discard its source position. Never guess annotation
        // offsets, but still hide reserved syntax in this text node only.
        if (start === undefined || end === undefined) {
          return hideInternalMarkers
            ? [{ ...node, value: hideInternalCitationMarkers(node.value ?? "") }]
            : [node];
        }
        const raw = content.slice(start, end);
        // CommonMark removes indentation/trailing whitespace around soft breaks.
        // Select the matching decoder for this node, and still require exact
        // equality rather than applying source offsets to normalized text.
        const decode = decodeString(raw) === node.value ? decodeString : decodeMarkdownSoftBreaks;
        if (decode(raw) !== node.value) return [node];
        const visibleText = (from: number, to: number) =>
          decode(
            hideInternalMarkers
              ? hideInternalCitationMarkers(content.slice(from, to))
              : content.slice(from, to),
          );
        const matching = citations
          .map((citation, index) => ({ citation, index }))
          .filter(({ citation }) => citation.start < end && citation.end > start);
        if (!matching.length) return [{ ...node, value: visibleText(start, end) }];
        // Aggregate only generated placeholders in this exact Markdown text run.
        // Paragraphs, formatting nodes, links, prose and line breaks stay boundaries.
        const groups: (typeof matching)[] = [];
        const isCompleteMarker = (citation: ChatCitation) =>
          citation.generatedMarker && citation.start >= start && citation.end <= end;
        for (const item of matching) {
          const group = groups.at(-1);
          const previous = group?.at(-1);
          if (
            group &&
            previous &&
            isCompleteMarker(previous.citation) &&
            isCompleteMarker(item.citation) &&
            /^[\t\p{Zs}]*$/u.test(content.slice(previous.citation.end, item.citation.start))
          ) {
            group.push(item);
          } else {
            groups.push([item]);
          }
        }
        const result: MarkdownNode[] = [];
        let cursor = start;
        for (const group of groups) {
          const { citation, index } = group[0];
          const from = Math.max(citation.start, start);
          const to = Math.min(group[group.length - 1].citation.end, end);
          // Splitting inside an entity or escaped punctuation is not a valid
          // rendered boundary. Check decoding separately before making a node.
          if (
            decode(content.slice(start, from)) +
              decode(content.slice(from, to)) +
              decode(content.slice(to, end)) !==
            node.value
          )
            return [node];
          if (cursor < from) result.push({ type: "text", value: visibleText(cursor, from) });
          result.push({
            type: "element",
            tagName,
            properties: {
              "data-citation-index": String(index),
              ...(group.length > 1
                ? { "data-citation-indices": group.map((item) => item.index).join(",") }
                : {}),
            },
            children: [{ type: "text", value: visibleText(from, to) }],
          });
          cursor = to;
        }
        if (cursor < end) result.push({ type: "text", value: visibleText(cursor, end) });
        return result;
      });
    };
    visit(tree);
  };
}

// Some model response paths omit the reserved Unicode delimiters altogether.
// Accept only complete reference sequences, not prefixes or ASCII identifiers.
// A backslash preserves an explicitly written literal example.
const strippedCitationMarker = /(?<![A-Za-z0-9_\\/-])cite(?:turn\d+url\d+)+(?![A-Za-z0-9_/-])/g;

/** Display projection only. Call on Markdown text nodes, never code or links. */
function hideInternalCitationMarkers(text: string): string {
  let visible = "";
  let cursor = 0;
  // OpenAI citation-formatting delimiters are reserved in answer prose.
  // Never resolve an unknown ID or manufacture a clickable annotation here.
  for (const match of text.matchAll(
    /\uE200cite[^\r\n\uE200\uE201]*(?:\uE201|(?=\uE200|\r|\n|$))/g,
  )) {
    visible += text.slice(cursor, match.index);
    cursor = match.index + match[0].length;
  }
  let end = text.length;
  const start = text.lastIndexOf("\uE200");
  if (start >= cursor) {
    const suffix = text.slice(start);
    if ("\uE200cite".startsWith(suffix) || /^\uE200cite[^\r\n\uE200\uE201]*$/.test(suffix)) {
      end = start;
    }
  }
  return (visible + text.slice(cursor, end)).replace(strippedCitationMarker, "");
}

/** Disable incomplete-Markdown repair while reserved citation syntax is present. */
export function hasInternalCitationSyntax(text: string): boolean {
  return (
    text.includes("\uE200cite") ||
    text.search(strippedCitationMarker) !== -1 ||
    ["\uE200", "\uE200c", "\uE200ci", "\uE200cit"].some((suffix) => text.endsWith(suffix))
  );
}

function decodeMarkdownSoftBreaks(text: string): string {
  return decodeString(text)
    .replace(/[ \t]+(?=\r\n?|\n)/g, "")
    .replace(/(?:\r\n?|\n)[ \t]*/g, "\n");
}
