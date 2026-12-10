const normalizeTitle = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase();

/**
 * Does a Doc's Markdown body open with an ATX `# Heading` that repeats the
 * node's own name?
 *
 * Agents (and people pasting from elsewhere) routinely start a Markdown file
 * with `# <title>`. The Doc page already shows the node name as its title, so
 * the same words would render twice, one above the other. When this returns
 * true the page omits its own title and lets the content's H1 stand in.
 *
 * Only the first non-blank line counts, only a level-1 ATX heading (an optional
 * closing `#` run is ignored), and the comparison ignores case and runs of
 * whitespace. Anything else — a different first heading, `## Title`, prose —
 * keeps the page title.
 */
export const docBodyLeadsWithTitle = (body: string, title: string): boolean => {
  const normalizedTitle = normalizeTitle(title);
  if (!normalizedTitle) return false;
  const firstLine = body
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .find((line) => line.trim() !== "");
  const heading = firstLine?.match(/^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/);
  return Boolean(heading?.[1]) && normalizeTitle(heading?.[1] ?? "") === normalizedTitle;
};
