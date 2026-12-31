/**
 * Markdown as a PREVIEW should read it: leading YAML frontmatter shown as a
 * `yaml` code block instead of being parsed as prose.
 *
 * Without this, every `SKILL.md` preview opened with a large heading reading
 * "name: … description: …". CommonMark has no frontmatter: the opening `---` is
 * a thematic break, and the lines above the closing `---` become a SETEXT
 * heading. Web (Streamdown) and the phone (react-native-markdown-display) both
 * did exactly that. The frontmatter is still shown — it is the skill's name and
 * description — just as the metadata it is.
 *
 * Only the rendered preview changes; a "Source" view keeps the file as written.
 */
const FRONTMATTER = /^﻿?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

export const markdownPreviewSource = (text: string): string => {
  const match = FRONTMATTER.exec(text);
  if (!match) return boldBesidePunctuation(text);
  const yaml = match[1] ?? "";
  const rest = boldBesidePunctuation(text.slice(match[0].length).replace(/^\s*\n/, ""));
  if (!yaml.trim()) return rest;
  // A fence longer than any backtick run inside, so the block cannot close early.
  const longestRun = Math.max(2, ...(yaml.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longestRun + 1);
  return `${fence}yaml\n${yaml}\n${fence}\n\n${rest}`;
};

/** What may stand before a fence: quotes and list items. */
const BLOCK_PREFIX = "[ \\t]*(?:(?:>|[-*+]|\\d{1,9}[.)])[ \\t]*)*";
const OPENING_FENCE = new RegExp(`^${BLOCK_PREFIX}(\`{3,}(?=[^\`]*$)|~{3,})`);
const CLOSING_FENCE = new RegExp(`^${BLOCK_PREFIX}(\`{3,}|~{3,})[ \\t]*$`);

const MARKDOWN = new RegExp(
  [
    /[*_`~<>|\\&]|\]\(|\]\[|\]:/, // emphasis, code, tags, quotes, tables, escapes, links
    /https?:\/\/|www\.|\S@[^\s@]{1,253}\.\S/, // addresses become links
    /^[ \t]*(?:#{1,6}|[-+]|\d{1,9}[.)])(?:[ \t]|$)/, // headings and lists
    /^[ \t]*(?:=+|-+)[ \t]*$/, // rules and underlined headings
    /^(?: {4}|\t)/, // code
  ]
    .map(({ source }) => source)
    .join("|"),
  "m",
);

/** Whether showing the text formatted could make any difference. */
export const mayBeMarkdown = (text: string): boolean => MARKDOWN.test(text);

const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
/** A line that is no part of the paragraph above it. */
const STARTS_BLOCK = /^[ \t]*(?:#{1,6}[ \t]|>|\||[-*+][ \t]|\d{1,9}[.)][ \t])/;

type Span = [start: number, end: number];

/** Code between backticks, which may go on in the next line. */
const inlineCodeSpans = (text: string, offset: number): Span[] => {
  const spans: Span[] = [];
  const runs = [...text.matchAll(/`+/g)];
  for (let index = 0; index < runs.length; index++) {
    const open = runs[index];
    if (!open || text[open.index - 1] === "\\") continue;
    for (let last = index + 1; last < runs.length; last++) {
      const close = runs[last];
      if (close?.[0].length !== open[0].length) continue;
      spans.push([offset + open.index, offset + close.index + close[0].length]);
      index = last;
      break;
    }
  }
  return spans;
};

/** Where the code in a text is, in blocks and in lines. */
const codeSpans = (text: string): Span[] => {
  const spans: Span[] = [];
  let fence: string | null = null;
  let isInList = false;
  let above: "blank" | "code" | "words" = "blank";
  let paragraph = "";
  let offset = 0;
  const endParagraph = () => {
    if (paragraph) spans.push(...inlineCodeSpans(paragraph, offset - paragraph.length));
    paragraph = "";
  };
  for (const line of text.split(/(?<=\n)/)) {
    const span: Span = [offset, offset + line.trimEnd().length];
    if (fence) {
      spans.push(span);
      if (CLOSING_FENCE.exec(line.trimEnd())?.[1]?.startsWith(fence)) fence = null;
      above = "words";
    } else if (!line.trim()) {
      endParagraph();
      if (above === "words") above = "blank";
    } else if (above !== "words" && !isInList && /^(?: {4}|\t)/.test(line)) {
      spans.push(span);
      above = "code";
    } else {
      fence = OPENING_FENCE.exec(line.trimEnd())?.[1] ?? null;
      if (fence || STARTS_BLOCK.test(line)) endParagraph();
      if (/^\S/.test(line)) isInList = LIST_ITEM.test(line) || (isInList && above === "words");
      if (fence) spans.push(span);
      else paragraph += line;
      above = "words";
    }
    offset += line.length;
  }
  endParagraph();
  return spans;
};

/** The text with everything but its code changed. */
const outsideCode = (text: string, change: (words: string) => string): string => {
  let result = "";
  let cursor = 0;
  for (const [start, end] of codeSpans(text)) {
    result += change(text.slice(cursor, start)) + text.slice(start, end);
    cursor = end;
  }
  return result + change(text.slice(cursor));
};

/**
 * Bold words that end or start with a punctuation mark, right beside other
 * words: `**重点：**请看`. Markdown wants a space there, which Chinese and
 * Japanese do not write, and shows the asterisks instead. A character without
 * any width, written as an entity, counts as the punctuation it asks for.
 */
const boldBesidePunctuation = (text: string): string =>
  text.includes("**")
    ? outsideCode(text, (words) =>
        words.replace(
          /(?<![*\\])\*\*(?=[^\s*])([^*\n]{0,500}[^\s*])\*\*(?!\*)/g,
          (bold, inside: string, at: number) => {
            const isWord = (character = " ") => /[^\s\p{P}\p{S}]/u.test(character);
            const isMark = (character = " ") => /[\p{P}\p{S}]/u.test(character);
            const before = isWord(words[at - 1]) && isMark(inside[0]) ? "&#8203;" : "";
            const after = isWord(words[at + bold.length]) && isMark(inside.at(-1)) ? "&#8203;" : "";
            return `${before}${bold}${after}`;
          },
        ),
      )
    : text;

const ADDRESS = /(?:https?:\/\/|www\.)[\x21-\x7e]+|\]\([^)\s]{0,2000}\)/;
const PATH = /(?<![\p{L}\p{N}])[A-Za-z]:\\\S+|(?<!\S)\\\\[\w.-]+\\\S+/u;
const STAR = /(?<=[\p{L}\p{N}])\*(?=[\p{L}\p{N}])/u;
const POWER = /(?<=[A-Za-z\d])\*\*(?=\d)|(?<=\d)\*\*(?=[A-Za-z\d])/;
const SIGNS = new RegExp(`${ADDRESS.source}|(${PATH.source}|${STAR.source}|${POWER.source})`, "gu");

/** Signs that Markdown would take for its own: `40*30*20`, `x**2`, `C:\\Users\\.ssh`. */
const keepSigns = (words: string): string =>
  words.replace(SIGNS, (found, sign?: string) => sign?.replace(/[\\*]/g, "\\$&") ?? found);

/** Markdown in which every sign in the words is still there once the marks are taken out. */
export const withTypedSigns = (text: string): string => outsideCode(text, keepSigns);

/** `[Note]: closed tomorrow` is no address to link to, and would not be shown at all. */
const keepNotes = (words: string): string =>
  words.replace(
    /^( {0,3})\[(?!\^)([^\]\n]{1,200}\]:)(?![ \t]*<?(?:[a-z][a-z\d+.-]*:|[/#.]))/gim,
    "$1\\[$2",
  );

/**
 * The numbers that items were given: "1. yes / 3. no" answers two questions,
 * and Markdown would call the second one 2. Such items stay lines of text.
 */
const keepNumbers = (lines: string[], isCode: (line: number) => boolean): string[] => {
  const kept = [...lines];
  let items: { line: number; number: number; sign: string }[] = [];
  const endList = () => {
    const isCounted = items.every(
      ({ number }, index) => number === (items[0]?.number ?? 0) + index,
    );
    const isOneNumber = items.every(({ number }) => number === items[0]?.number);
    if (!isCounted && !isOneNumber)
      for (const { line } of items)
        kept[line] = (kept[line] ?? "").replace(/^( {0,3}\d{1,9})([.)])/, "$1\\$2");
    items = [];
  };
  for (const [line, words] of lines.entries()) {
    const item = isCode(line) ? null : /^ {0,3}(\d{1,9})([.)])[ \t]+\S/.exec(words);
    const [, number, sign = ""] = item ?? [];
    if (number) {
      if (items[0] && items[0].sign !== sign) endList();
      items.push({ line, number: Number(number), sign });
    } else if (/^\S/.test(words) && (!lines[line - 1]?.trim() || STARTS_BLOCK.test(words))) {
      endList();
    }
  }
  endList();
  return kept;
};

const QUOTE = /^[ \t]*>/;

/**
 * Markdown as somebody types it into a box: every word and every line stays.
 *
 * What is typed there was plain text for long, and much of it still is. Markdown
 * joins lines that follow each other into one paragraph, so "Phone: 1" /
 * "Address: 2" would run together; an answer typed right below a quote would
 * become part of it; and signs that mean something else to the author would
 * vanish. Code is left alone.
 */
export const typedMarkdown = (text: string): string => {
  const words = boldBesidePunctuation(outsideCode(text, (part) => keepNotes(keepSigns(part))));
  const typed = words.split(/\r?\n/);
  let fence: string | null = null;
  const inFence = typed.map((line) => {
    const wasOpen = fence;
    if (!fence) fence = OPENING_FENCE.exec(line)?.[1] ?? null;
    else if (CLOSING_FENCE.exec(line)?.[1]?.startsWith(fence)) fence = null;
    return Boolean(wasOpen ?? fence);
  });
  const isCode = (line: number) => inFence[line] ?? false;
  return keepNumbers(typed, isCode)
    .map((line, index, lines) => {
      const next = lines[index + 1];
      if (isCode(index) || !line.trim() || !next?.trim()) return line;
      if (QUOTE.test(line) && !QUOTE.test(next)) return `${line}\n`;
      // A line of dashes would make a heading of the words above it.
      if (/^ {0,3}(?:-{3,}|={3,})[ \t]*$/.test(next)) return `${line}\n`;
      return line.endsWith("\\") ? line : `${line.trimEnd()}  `;
    })
    .map((line, index) =>
      !isCode(index) && /^ {0,3}(?:-{1,2}|=+)[ \t]*$/.test(line)
        ? line.replace(/[-=]/, "\\$&")
        : line,
    )
    .join("\n");
};

/** For where there are no checkboxes: each item with a sign that says whether it is done. */
export const writeOutCheckboxes = (text: string): string =>
  outsideCode(text, (words) =>
    words.replace(
      /^([ \t>]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\](?=[ \t])/gm,
      (_, bullet: string, mark: string) => `${bullet}${mark === " " ? "☐" : "☑"}`,
    ),
  );

/** Private-use characters, which Markdown takes for letters. */
const MARKER = /\uE000(\d+)\uE001/;

/** Nobody writes them by hand; what looks like a marker in a text must not become one. */
const withoutMarkers = (text: string): string => text.replace(/[\uE000-\uE003]/g, "\uFFFD");

/** Inside an address or the name of a picture, which are no words of the text. */
const IN_ADDRESS = /(?:https?:\/\/|www\.|\]\()\S*$|!\[[^\]\n]*$/;

/**
 * Puts a marker in place of each span, for what is shown in its own way inside
 * formatted text, such as a mention. In code and in addresses the words stay as
 * they are.
 */
export const markInMarkdown = (
  text: string,
  spans: readonly { start: number; end: number }[],
): string => {
  const words = withoutMarkers(text);
  if (spans.length === 0) return words;
  const code = codeSpans(words);
  let result = "";
  let cursor = 0;
  for (const [index, { start, end }] of [...spans.entries()].sort(
    ([, left], [, right]) => left.start - right.start,
  )) {
    if (start < cursor || end > text.length) continue;
    if (code.some(([from, to]) => start < to && end > from)) continue;
    if (IN_ADDRESS.test(words.slice(Math.max(cursor, start - 500), start))) continue;
    result += `${words.slice(cursor, start)}\uE000${index}\uE001`;
    cursor = end;
  }
  return result + words.slice(cursor);
};

/** The words and the markers in a piece of text; a marker is the number of its span. */
export const splitMarkers = (text: string): (string | number)[] =>
  text
    .split(new RegExp(MARKER, "g"))
    .map((part, index) => (index % 2 ? Number(part) : part))
    .filter((part) => part !== "");

/** Fenced code that is shown as what it draws. */
export type MarkdownDrawing = "mermaid" | "svg";

export const markdownDrawing = (language: string | undefined): MarkdownDrawing | null => {
  const name = language?.trim().toLowerCase();
  return name === "mermaid" || name === "svg" ? name : null;
};

/** What a drawing says it shows: Mermaid's `accTitle` or `title`, or the SVG's `<title>`. */
export const markdownDrawingTitle = (kind: MarkdownDrawing, source: string): string | null => {
  const title =
    kind === "svg"
      ? /<title[^>]*>([^<]+)<\/title>/i.exec(source)?.[1]
      : (/^[ \t]*accTitle[ \t]*:[ \t]*(.+)$/m.exec(source) ??
          /^[ \t]*title(?:[ \t]*:)?[ \t]+(.+)$/m.exec(source))?.[1];
  return title?.trim().replace(/^(["'])(.*)\1$/, "$2") || null;
};

/** For where nothing can be drawn, such as an email: each drawing as `write` puts it in words. */
export const writeOutMarkdownDrawings = (
  text: string,
  write: (title: string | null) => string,
): string => {
  const kept: string[] = [];
  let open: { fence: string; kind: MarkdownDrawing | null; lines: string[] } | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (open) {
      const closes = CLOSING_FENCE.exec(line)?.[1]?.startsWith(open.fence);
      if (!open.kind) kept.push(line);
      else if (closes) kept.push(write(markdownDrawingTitle(open.kind, open.lines.join("\n"))));
      else open.lines.push(line);
      if (closes) open = null;
      continue;
    }
    const fence = OPENING_FENCE.exec(line);
    const kind = fence ? markdownDrawing(line.slice(fence[0].length).trim().split(/\s/)[0]) : null;
    if (fence?.[1]) open = { fence: fence[1], kind, lines: [] };
    if (!kind) kept.push(line);
  }
  if (open?.kind) kept.push(write(markdownDrawingTitle(open.kind, open.lines.join("\n"))));
  return kept.join("\n");
};

const FENCE_LINE = new RegExp(`^${BLOCK_PREFIX}(?:\`{3,}[^\`\\n]*|~{3,}.*)$`, "gm");

const KEPT = /\uE002(\d+)\uE003/g;

/** What Markdown says, line by line and without its marks. A picture is named by what it shows. */
export const markdownWithoutMarks = (markdown: string): string => {
  const kept: string[] = [];
  const keep = (words: string) => `\uE002${kept.push(words) - 1}\uE003`;
  // An address may hold a sign that was kept before it.
  const putBack = (_: string, index: string): string =>
    (kept[Number(index)] ?? "").replace(KEPT, putBack);
  const typed = withTypedSigns(withoutMarkers(markdown));
  return writeOutMarkdownDrawings(typed, (title) => `[${title ?? "…"}]`)
    .replace(FENCE_LINE, "")
    .replace(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g, (_, __, code: string) => keep(code.trim()))
    .replace(/\\([\\`*{}[\]()#+\-.!_>~|])/g, (_, mark: string) => keep(mark))
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/!\[([^[\]\n]*)\]\((?:[^()\n]|\([^()\n]{0,200}\)){0,2000}\)/g, "[$1]")
    .replace(/\[([^[\]\n]+)\]\((?:[^()\n]|\([^()\n]{0,200}\)){0,2000}\)/g, "$1")
    .replace(/https?:\/\/[^\s<>*]+/g, keep)
    .replace(/^[ \t]*(?:\|[ \t]*)?:?---[-:| \t]*$/gm, "")
    .replace(/^[ \t]*(?:(?:#{1,6}|>|[-*+])[ \t]+)+/gm, "")
    .replace(/^[ \t]*>/gm, "")
    .replace(/^\[ \][ \t]+/gm, "☐ ")
    .replace(/^\[[xX]\][ \t]+/gm, "☑ ")
    .replace(/^[ \t]*\||\|[ \t]*$/gm, "")
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "$1")
    .replace(/(?<![\p{L}\p{N}_])__(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])/gu, "$1")
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "$1")
    .replace(/(?<![\p{L}\p{N}*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\p{L}\p{N}*])/gu, "$1")
    .replace(/(?<![\p{L}\p{N}_])_(?=\S)([^_\n]+?)(?<=\S)_(?![\p{L}\p{N}_])/gu, "$1")
    .replace(KEPT, putBack)
    .trim();
};

const isTableRow = (line: string | undefined): line is string => Boolean(line?.includes("|"));
/** The line of dashes under the head of a table. */
const isTableRule = (line: string | undefined): boolean =>
  isTableRow(line) && line.includes("-") && /^[-:| \t]+$/.test(line);

const withoutTables = (markdown: string): string => {
  const kept: string[] = [];
  let isInTable = false;
  const lines = markdown.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    isInTable = isTableRow(line) && (isInTable || isTableRule(lines[index + 1]));
    if (!isInTable) kept.push(line);
  }
  return kept.join("\n");
};

/** More than any row has room for. A list shows many rows, so none may take long. */
const ONE_LINE_CHARS = 4000;

/**
 * The same on one line: for a row in a list, where there is no room for more.
 * A table says nothing there without its columns, so it is left out as long as
 * there are other words.
 */
export const markdownOneLine = (markdown: string): string => {
  const start = markdown.slice(0, ONE_LINE_CHARS);
  const onOneLine = (text: string) => markdownWithoutMarks(text).replace(/\s+/g, " ");
  return onOneLine(withoutTables(start)) || onOneLine(start);
};
