/**
 * `/templates.skill` — "help me pick a template", behind one address.
 *
 * A template's own page already has an install address. Someone on the gallery has not chosen
 * yet, so this one hands the choosing to their agent too: it reads the list, asks what they
 * want done, recommends a few, and installs the one they pick.
 *
 * Pure: each host's route resolves the catalog and passes it in.
 */

import type { TemplateCardVO, TemplateCatalogVO } from "busabase-contract/domains/templates/types";
import { iStringParse } from "openlib/i18n/i-string";
import { AGENT_BRAND } from "../../../agent-brand";

export const TEMPLATE_PICKER_PATH = "/templates.skill";

const { cliPackage: CLI, displayName: PRODUCT, skillName: SKILL } = AGENT_BRAND;
const BUSABASE_CLI = `npx --yes ${CLI}@latest`;

/** `spaceId` tells the agent where to install, so it need not ask. */
export const buildTemplatePickerUrl = (site: string, spaceId?: string): string =>
  `${site.replace(/\/$/, "")}${TEMPLATE_PICKER_PATH}${spaceId ? `?space=${encodeURIComponent(spaceId)}` : ""}`;

/** Printed into commands the agent runs, so only an id's own characters pass. */
export const parseTemplatePickerSpace = (value: string | null): string | undefined =>
  value && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : undefined;

const line = (value: string, max: number): string => {
  const flat = value
    .replace(/\p{Cc}/gu, " ")
    .replace(/[`<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

export interface TemplatePickerOptions {
  site: string;
  spaceId?: string;
  catalog: TemplateCatalogVO;
  /**
   * Hosts with one install address per template (Cloud) pass it. Desktop has none, so the
   * guide spells the two install commands out instead.
   */
  templateAddress?: (id: string) => string;
  /** The id `templateAddress` expects. */
  templateId?: (template: TemplateCardVO) => string;
}

export const buildTemplatePickerMarkdown = ({
  site: rawSite,
  spaceId,
  catalog,
  templateAddress,
  templateId = (template) => template.id.split("/").filter(Boolean).at(-1) ?? template.name,
}: TemplatePickerOptions): string => {
  const site = rawSite.replace(/\/$/, "");
  const frontmatter = `---
name: ${SKILL}-template-picker
description: Help your user choose a ${PRODUCT} template and install it.
---`;
  if (catalog.error || catalog.templates.length === 0) {
    return `${frontmatter}

# The template list cannot be read right now

This is temporary. Retry this same address in a minute. If it still fails, tell the user and stop;
do not install from another source.
`;
  }

  const byCategory = new Map<string, TemplateCardVO[]>();
  for (const template of catalog.templates) {
    const bucket = byCategory.get(template.category);
    if (bucket) bucket.push(template);
    else byCategory.set(template.category, [template]);
  }
  const list = [...byCategory]
    .map(
      ([category, templates]) =>
        `### ${line(category, 60)}\n\n${templates
          .map((template) => {
            const title = template.displayName
              ? iStringParse(template.displayName, "en")
              : template.name;
            return `- \`${templateId(template)}\` **${line(title, 80)}**: ${line(iStringParse(template.description, "en"), 160)}`;
          })
          .join("\n")}`,
    )
    .join("\n\n");

  const install = templateAddress
    ? `Read this address as plain text (for example with curl), with the chosen template's id in place of
\`<id>\`, and follow it. It covers sign-in, the install and a first try:

${templateAddress("<id>")}`
    : `Your environment must reach the ${PRODUCT} at ${site} through the \`${SKILL}\` skill, the ${PRODUCT} MCP or
\`${CLI}\`. If it does not, follow ${site}/SETUP_SKILL.md first. Then run both commands, with the
chosen template's id in place of \`<id>\`:

\`\`\`bash
${BUSABASE_CLI} install from-github --repo-url https://github.com/${catalog.repo}/tree/${encodeURIComponent(catalog.ref)}/templates/<id> --into-folder <id> --output json
npx skills add https://github.com/${catalog.repo}/tree/${encodeURIComponent(catalog.ref)}/templates/<id>
\`\`\`

The first installs the template's folders, tables, app and other resources. The second installs its
skill for you; read the installed \`SKILL.md\` and follow it.`;

  return `${frontmatter}

# Help your user pick a ${PRODUCT} template

A template is a ready-made starting point for one job: tables, documents, an app and a skill that
teaches you how to run it. Speak the user's language, in plain words.

## Step 1 — Ask, then recommend

If they have not said it already, ask what work they want you to take on. Then recommend the two or
three templates below that fit best, with a sentence or two each: what it creates, and when it is the
right choice. If none fits, say so.

**Wait for them to pick.** Install nothing before that.

## Step 2 — Install the one they picked

${install}
${spaceId ? `\nInstall into space \`${spaceId}\`; do not choose another.\n` : ""}
## Step 3 — Report

Say what was installed and what, if anything, waits for their review. If a step failed, say which one
and what already succeeded; do not call it finished.

## Templates (${catalog.templates.length})

${list}
`;
};
