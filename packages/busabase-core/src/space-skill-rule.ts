/**
 * "Space skills" — worded once for every busabase skill surface.
 *
 * A space has its own skill (`/nanfeng`) only when one of its admins names it in the Cloud web app
 * (sidebar → Connect agents). Both prompts that dialog hands out — "Me" and "Invite teammates" —
 * lead to a server-rendered guide that installs it with `busabase-cli skill space`, so adding a
 * skill to someone's machine starts from a choice they made on the website. The general skill only
 * points there: it neither installs, updates nor removes skills. That also keeps "writes into the
 * agent's skills directory" out of the published skill, which skill scanners rate as a risk.
 *
 * The last paragraph covers one Skill node installed the same way (`skill link`, or "Install in my
 * agent" on the node's menu). It is an answer to a request, not advice, for the same reason.
 *
 * Surfaces: `skill-doc.ts` (`/SETUP_SKILL.md`, `busabase-cli skill`), the hand-written
 * `.agents/skills/busabase/SKILL.md`, and `scripts/busabase-skills-plugin/SKILL.md.tmpl` (the MCP
 * plugin). Each carries {@link SPACE_SKILL_RULE_MARKDOWN} verbatim;
 * `tests/space-skill-rule-parity.test.ts` enforces it.
 */

/** Section title every surface puts above the rule. */
export const SPACE_SKILL_SECTION_TITLE = "Space skills";

/**
 * The canonical rule, hard-wrapped the way the hand-written `SKILL.md` wraps it so the parity test
 * can demand the whole block verbatim. `skill-doc.ts` interpolates it, so its escaped backticks are
 * resolved once here rather than re-escaped in a second template literal.
 */
export const SPACE_SKILL_RULE_MARKDOWN = `Some spaces have a short name, such as \`/nanfeng\`, that works as a skill of its own. Whether to
have one is the user's decision, made on the website: when they want a shortcut to a space, tell
them to open that space in the browser → **Connect agents** (接入 Agent). An owner or admin names
the space there, and the prompt they copy from that dialog sets the shortcut up in whichever agent
they paste it into. Do not create, install or change these skills yourself unless you are
following that prompt.

When a message starts with such a name and its skill is installed, follow that skill: it reads the
space live with \`busabase-cli space overview --space-id <id>\`, as the signed-in user may see it. If
the user asks what the shortcut put on this machine or wants it gone, answer plainly and in full:
it is one small file with the space's id and server, no data, and \`busabase-cli skill space --help\`
shows how to remove it.

One of a space's own skills can be put on this machine the same way, also only when the user asks
for it: \`busabase-cli skill link --help\` shows how, and how to remove it. It leaves a pointer, never
a copy. Do not suggest it: every skill in a connected space already works without it.`;
