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
  if (!match) return text;
  const yaml = match[1] ?? "";
  const rest = text.slice(match[0].length).replace(/^\s*\n/, "");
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

/**
 * Markdown as somebody types it into a box: a new line stays a new line.
 *
 * Markdown joins lines that follow each other into one paragraph, so what was
 * written as plain text ("Phone: 1" / "Address: 2") would run together once it
 * is shown formatted. Code keeps its lines anyway and is left alone.
 */
export const keepMarkdownLineBreaks = (text: string): string => {
  const lines = text.split(/\r?\n/);
  let fence: string | null = null;
  return lines
    .map((line, index) => {
      if (fence) {
        const closing = CLOSING_FENCE.exec(line)?.[1];
        if (closing?.startsWith(fence)) fence = null;
        return line;
      }
      fence = OPENING_FENCE.exec(line)?.[1] ?? null;
      if (fence || !line.trim() || !lines[index + 1]?.trim() || line.endsWith("\\")) return line;
      return `${line.trimEnd()}  `;
    })
    .join("\n");
};
