/**
 * "A file is filed only when it can be found" — worded once for every agent surface.
 *
 * Busabase stores, indexes and searches a file's text but never extracts it from a binary file, so
 * a PDF or a scan stays invisible to search until an agent hands its text back. This rule used to
 * be written by hand per surface, and each one learned it at a different time: the repo skill in
 * #8363, `busabase-cli skill` two months later in #9454, and the MCP surfaces not at all, because a
 * comment said MCP had no tool for it. It does: `assets_put_text`.
 *
 * Surfaces:
 *
 * - `skill-doc.ts` — `/SETUP_SKILL.md` and `busabase-cli skill`
 * - `mcp-skill.ts` — the whole rule in the `busabase://skill` resource (guide topic `workspace`);
 *   the session instructions carry {@link ATTACHMENT_TEXT_RULE_HEADING} and the tool names only,
 *   because Claude Code shows just their first 4096 characters
 * - `.agents/skills/busabase/SKILL.md` — hand-written, copied byte for byte into the OpenClaw plugin
 * - `scripts/busabase-skills-plugin/SKILL.md.tmpl` — the MCP-first skill every other plugin bundles
 *
 * The rule names no command, so it reads the same on every transport. HOW to hand the text back
 * differs (`assets put-text` on the CLI, `assets_put_text` over MCP), so each surface continues the
 * bullet with its own steps. `tests/attachment-text-rule-parity.test.ts` demands the whole block
 * verbatim on every surface, followed by a call that surface's agents can actually make.
 */

/** The sentence every surface opens the rule with. */
export const ATTACHMENT_TEXT_RULE_HEADING = "**A file is filed only when it can be found.**";

/**
 * The canonical rule, hard-wrapped the way the hand-written `SKILL.md` wraps it so the parity test
 * can demand the whole block verbatim.
 */
export const ATTACHMENT_TEXT_RULE_MARKDOWN = `- ${ATTACHMENT_TEXT_RULE_HEADING} Busabase searches a file's text but never extracts
  it: a PDF, scan, photo, Office file, recording or video stays invisible to search until an agent
  hands its text back. After you upload one that someone may need to find later, do this in the
  same task, without being asked. "Uploaded" alone is not done.
  1. Attach it to its record or node first (create the record when the document *is* the entity).
     A file attached to nothing yet is refused unless your key can manage the space; an older
     server words that as \`Asset not found\`.
  2. Extract the text from your local copy with the best tool you have: a PDF or Office parser,
     OCR, speech-to-text, or your own file reader.
  3. Hand the text back to that asset. Record fields get structured values and a short summary,
     never the full text.
  4. Prove it: search for a phrase from the file.

  If you cannot extract or hand back the text (no tool, a failed extraction, a key below write
  level, a record still in review), leave the file \`missing\`, say what remains, and don't report it
  as searchable. Mark it as having no text only after extraction, including OCR, found none; never
  to clear the list. Text files (csv, md, json…) are searchable on upload, and covers and logos
  nobody searches by content need nothing.`;
