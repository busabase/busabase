/**
 * The "let your agent pick and install one" prompt on the Template Center home.
 *
 * The per-template install prompt (`buildAgentInstallPrompt`) already knows
 * WHICH template. This one does not: the agent reads the catalog, asks what the
 * user wants to get done, recommends a few, and installs the one they choose —
 * with the same two commands the per-template prompt prints.
 *
 * Pure: localized strings in, text out.
 */
import { renderAgentConnectionCheck } from "../../dashboard/helpers/agent-prompt-dispatch";

export interface TemplateCatalogSource {
  /** `owner/repo` the catalog was built from. */
  repo: string;
  ref: string;
}

/** The machine-readable catalog every template's name, blurb, tags and subdir live in. */
export const templateCatalogJsonUrl = ({ repo, ref }: TemplateCatalogSource): string =>
  `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/templates.json`;

/** The per-template commands, with `<subdir>` / `<name>` left for the agent to fill in. */
export const buildTemplateCatalogInstallCommand = ({
  repo,
  ref,
}: TemplateCatalogSource): string => {
  const base = `https://github.com/${repo}/tree/${encodeURIComponent(ref)}`;
  return [
    `npx --yes busabase-cli@latest install ${base}/<subdir> --skill <name>`,
    `npx skills add ${base}/<subdir>`,
  ].join("\n");
};

export interface TemplateCatalogAgentPromptOptions extends TemplateCatalogSource {
  /** Localized body with `{catalogUrl}`, `{command}` and `{connectionCheck}`. */
  template: string;
  /** `messages.agentPrompts.connectionCheck`, shared with every other agent prompt. */
  connectionCheck: string;
  setupUrl: string;
  /** Cloud, signed in: the space the agent must confirm it is connected to. */
  targetSpaceId?: string;
  fmt: (template: string, values: Record<string, string>) => string;
}

export const buildTemplateCatalogAgentPrompt = ({
  repo,
  ref,
  template,
  connectionCheck,
  setupUrl,
  targetSpaceId,
  fmt,
}: TemplateCatalogAgentPromptOptions): string =>
  fmt(template, {
    catalogUrl: templateCatalogJsonUrl({ repo, ref }),
    command: buildTemplateCatalogInstallCommand({ repo, ref }),
    connectionCheck: renderAgentConnectionCheck({ connectionCheck, fmt, setupUrl, targetSpaceId }),
  });
