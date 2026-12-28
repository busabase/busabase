/** What the API fills in when nobody wrote a message (the schema defaults in `busabase-contract`). */
const DEFAULT_COMMIT_MESSAGES: ReadonlySet<string> = new Set([
  "Initial change request",
  "Initial changeRequest",
  "Update node tree",
  "Delete record",
  "Revise operation",
  "Update skill",
  "Update drive",
  "Update doc",
  "Create view",
  "Update view",
  "Delete view",
  "Restore view",
  "Add field",
]);

/** The author's own words about a change, or null when they said nothing. */
export const writtenMessage = (message: string | null | undefined): string | null => {
  const words = message?.trim();
  return words && !DEFAULT_COMMIT_MESSAGES.has(words) ? words : null;
};
