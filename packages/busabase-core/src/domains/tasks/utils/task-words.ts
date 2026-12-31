import { MAX_TASK_TITLE_CHARS } from "busabase-contract/domains/tasks/types";
import type { CommentMentionVO } from "busabase-contract/types";
import { markdownWithoutMarks } from "openlib/utils/markdown-preview";

/** A line, not a paragraph: what does not fit goes along as the reason. */
const MAX_TITLE_FROM_COMMENT = Math.min(120, MAX_TASK_TITLE_CHARS);

type Span = Pick<CommentMentionVO, "start" | "end">;

/** What is left of the words without the names they were addressed to. */
const withoutMentions = (body: string, mentions: readonly Span[]): string =>
  [...mentions]
    .sort((left, right) => right.start - left.start)
    .reduce((text, { start, end }) => `${text.slice(0, start)} ${text.slice(end)}`, body)
    .replace(/[^\S\n]+/g, " ")
    .replace(/^[\s,，、:：]+|[\s,，、:：]+$/g, "");

/**
 * A comment as a task. The first line says what to do; when there is more, all
 * of it goes along. Null when it says nothing but names.
 */
export const toTaskWords = (
  body: string,
  mentions: readonly Span[],
): { title: string; why: string | null } | null => {
  const text = withoutMentions(body, mentions);
  if (!text) return null;
  const firstLine =
    markdownWithoutMarks(text).split("\n", 1)[0]?.replace(/\s+/g, " ").trim() || text;
  const letters = [...firstLine];
  const title =
    letters.length > MAX_TITLE_FROM_COMMENT
      ? `${letters.slice(0, MAX_TITLE_FROM_COMMENT - 1).join("")}…`
      : firstLine;
  return { title, why: title === text ? null : text };
};
