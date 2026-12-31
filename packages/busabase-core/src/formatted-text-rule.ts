/**
 * Which form a text should take, now that every text people read closely is shown formatted: worded
 * once for every agent surface, the way `attachment-text-rule.ts` is.
 *
 * An agent that is not told writes three prices as a sentence, because that is what a comment used
 * to show. Told only that Markdown works, it puts a heading over "yes, go ahead". So the rule says
 * both when to use a form and when to use none.
 *
 * It names no command. `tests/formatted-text-rule-parity.test.ts` demands it word for word in
 * `.agents/skills/busabase/SKILL.md`, both MCP guides, the HTTP skill and the plugins' skill.
 */
export const FORMATTED_TEXT_RULE = `**What you write is Markdown and people see it formatted**, not only in a Doc, a task, a \`markdown\`
field or a folder readme. The same goes for a comment, a change's \`message\`, the reason for a review, a
reminder's note and the instructions of a form or a field. Let what it says choose the form:

- Several prices, dates or options side by side are a table. What is left to do is a checklist.
- A review shows the old and the new values by itself. A change's \`message\` says what it cannot: why,
  what stays as it is, which options there were.
- A way that branches, or who hands what to whom, is a diagram, in a code block marked \`mermaid\`. A
  layout is a picture, in a code block marked \`svg\` (a Doc shows that one as code). Name both.
- What one sentence says stays one sentence: a short answer needs no heading, no list and no table.
- The first line says the point by itself. A list shows little more than that; a notification and an
  email show the words without their form.`;
