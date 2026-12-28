import { z } from "zod";

/** The author's own words about something new, on every create endpoint. */
export const createMessageSchema = z
  .string()
  .optional()
  .describe(
    "Why this is being made, in one sentence for whoever reviews it. It is also what the history shows.",
  );
