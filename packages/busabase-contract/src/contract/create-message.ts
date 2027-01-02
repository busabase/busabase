import { z } from "zod";

/** What a text that people read can hold, for the description of each input that takes one. */
export const FORMATTED_TEXT =
  "Markdown, shown formatted: lists, tables, links, code; a fenced `mermaid` or `svg` block is drawn.";

/** A list and a notification show a change's message on one line, the review all of it. */
export const MORE_BELOW =
  "Lists show it on one line, so the first line says the point by itself. More to know, such as what stays as it is, goes below that in Markdown, which the review shows formatted next to the old and new values.";

/**
 * How to explain a change, on every input whose `message` a reviewer reads in a list of many.
 *
 * The Chinese example is what makes the language rule work: with an English example alone, agents
 * writing among Chinese rows still answered in English most of the time.
 */
export const changeMessage = (example: string): string =>
  `One plain sentence for the reviewer, also kept in the history: what changes and why, so that somebody who was not there can decide. No ids, batch numbers or internal codes. Same language as the content you change, whatever language your instructions are in: "${example}" among English rows, "新增客户 Acme：六月线上活动来的，有采购意向" among Chinese ones.`;

/** The author's own words about something new, on every create endpoint. */
export const createMessageSchema = z
  .string()
  .optional()
  .describe(
    `Why this is being made, in one sentence for whoever reviews it. It is also what the history shows. ${MORE_BELOW}`,
  );
