import { z } from "zod";

/** What a text that people read can hold, for the description of each input that takes one. */
export const FORMATTED_TEXT =
  "Markdown, shown formatted: lists, tables, links, code; a fenced `mermaid` or `svg` block is drawn.";

/** A list and a notification show a change's message on one line, the review all of it. */
export const MORE_BELOW =
  "Lists show it on one line, so the first line says the point by itself. More to know, such as what stays as it is, goes below that in Markdown, which the review shows formatted next to the old and new values.";

/** The author's own words about something new, on every create endpoint. */
export const createMessageSchema = z
  .string()
  .optional()
  .describe(
    `Why this is being made, in one sentence for whoever reviews it. It is also what the history shows. ${MORE_BELOW}`,
  );
