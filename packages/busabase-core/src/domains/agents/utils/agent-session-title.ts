import { AGENT_SESSION_TITLE_MAX } from "busabase-contract/domains/agents/types";

/** Long enough to say what a conversation is about, short enough for one line of a list. */
const PROMPT_TITLE_LENGTH = 60;

/** How much of a pasted message is looked at. Its topic is at the top. */
const SCANNED_LENGTH = 20_000;
const SCANNED_LINE_LENGTH = 2_000;

/**
 * Titles an agent sends before it has one, such as Buda's until its own naming
 * finishes. Taking one would replace what the person wrote with nothing.
 */
const PLACEHOLDER_TITLES = new Set(["new session", "new chat", "new conversation", "untitled"]);

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** One line of text: no control characters (Postgres refuses NUL) and single spaces. */
const toOneLine = (text: string): string =>
  text
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

/**
 * Cut to `limit` characters as a reader counts them, never through an emoji or
 * an accented letter, and never past what the title schema accepts.
 */
const cutTitle = (text: string, limit: number): string => {
  const kept: string[] = [];
  let length = 0;
  for (const { segment } of graphemes.segment(text)) {
    // One unit stays free for the ellipsis.
    if (kept.length >= limit || length + segment.length >= AGENT_SESSION_TITLE_MAX) {
      const cut = kept.join("");
      // Back to the end of a word, unless the text has no spaces to speak of.
      const wordEnd = cut.lastIndexOf(" ");
      return `${(wordEnd > cut.length * 0.6 ? cut.slice(0, wordEnd) : cut).trimEnd()}…`;
    }
    kept.push(segment);
    length += segment.length;
  }
  return text;
};

/** The words of one Markdown line. Empty for a line that only carries structure. */
const plainLine = (raw: string): string => {
  const line = raw.slice(0, SCANNED_LINE_LENGTH).trim();
  if (/^(?:`{3,}|~{3,})/.test(line) || /^(?:[-*_=]\s*){3,}$/.test(line)) return "";
  if (/^<[/!?]?[a-z][^<>]*>$/i.test(line)) return "";
  return toOneLine(
    line
      .replace(/^(?:(?:>|#{1,6}|[-*+]|\d{1,3}[.)]|\[[ x]\])\s+)+/i, "")
      .replace(/!?\[([^[\]]*)\]\([^()]*\)/g, "$1")
      .replace(/(\*{1,3}|~~)(\S(?:.*?\S)?)\1/g, "$2")
      .replace(/(?<![\p{L}\p{N}_])(_{1,3})(\S(?:.*?\S)?)\1(?![\p{L}\p{N}_])/gu, "$2")
      .replace(/`+([^`]+)`+/g, "$1"),
  );
};

/**
 * What a conversation's first message says it is about: its first line with
 * words in it. `null` when there is none, as with files sent on their own.
 */
export function agentSessionTitleFromPrompt(text: string): string | null {
  let wordless: string | null = null;
  for (const raw of text.slice(0, SCANNED_LENGTH).split(/[\r\n]+/)) {
    const line = plainLine(raw);
    if (!line) continue;
    if (/[\p{L}\p{N}]/u.test(line)) return cutTitle(line, PROMPT_TITLE_LENGTH);
    wordless ??= line;
  }
  return wordless && cutTitle(wordless, PROMPT_TITLE_LENGTH);
}

/** The title an agent gave the conversation, or `null` when it gave none. */
export function agentSessionTitleFromAgent(title: unknown): string | null {
  if (typeof title !== "string") return null;
  const line = toOneLine(title.slice(0, SCANNED_LINE_LENGTH));
  if (!line || PLACEHOLDER_TITLES.has(line.toLowerCase())) return null;
  return cutTitle(line, AGENT_SESSION_TITLE_MAX);
}

/** The title a person typed, already held to the schema's length. */
export function agentSessionTitleFromPerson(title: string): string | null {
  return toOneLine(title) || null;
}
