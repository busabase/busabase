/**
 * The oldest `busabase` skill this server's setup guides can work with.
 *
 * Every entry guide (`/SETUP_SKILL.md`, `/join`, `/t/<template>.skill`) is written by the server
 * the agent is connecting to, so the server states what it needs and the agent compares that with
 * `metadata.version` in the copy it already has. New enough is left alone: an older self-hosted
 * server never asks for an update, and nobody updates on every visit.
 *
 * Raise it only when a guide or a server feature needs instructions that older skills lack. It can
 * never be higher than the version in `.agents/skills/busabase/SKILL.md` (a test checks), and that
 * skill must be published before the raise is deployed.
 */
import { type AgentBrandConfig, BUSABASE_AGENT_BRAND, renderAgentBrandText } from "./agent-brand";

export const MIN_BUSABASE_SKILL_VERSION = "1.18.0";

const SKILLS_INSTALL =
  "npx skills add busabase/skills --skill busabase busabase-app-creator --global --agent <current-agent> --yes";

/**
 * Install the permanent skills, or bring an old copy up to what this server needs. A reinstall
 * overwrites a copy the user edited, so an existing one goes through `skill update`, which does not.
 */
export const renderInstallOrUpdateSkills = (
  brand: AgentBrandConfig = BUSABASE_AGENT_BRAND,
): string =>
  renderAgentBrandText(
    `**No \`busabase\` skill yet?** Install both:

\`\`\`bash
${SKILLS_INSTALL}
\`\`\`

**Already have it?** Do not reinstall: that drops the user's edits. This server needs
\`metadata.version\` **${MIN_BUSABASE_SKILL_VERSION}** in its \`SKILL.md\`. Same or newer: leave it. Older or missing: run
\`npx --yes busabase-cli@latest skill update\` and say so. If it reports local edits, tell the
user at the end. If it fails or has nothing to update, carry on.`,
    brand,
  );
