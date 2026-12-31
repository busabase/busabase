/**
 * Turns a page's prompts (`en.ts` and its siblings) into what the prompts dialog, the "copy
 * locator" action and the phone app show and copy.
 *
 * Every one of them is a sentence naming the page, the page's agent address, and the request.
 * The rules an agent must follow are served at the address, see `helpers/node-guide.ts`.
 */

import { fmt } from "../../../i18n/fmt";
import type { CoreI18nMessages } from "../../../i18n/messages";
import type { NodePrompt } from "../helpers/node-agent-prompts";
import type { AgentGuide } from "../helpers/node-guide";
import { fillPromptSlots, hasPromptSlots } from "../helpers/prompt-slots";
import {
  type NamedPage,
  type OtherPage,
  PAGE_PROMPTS,
  type PagePromptCopy,
  type PromptPage,
} from "./catalog";

const TITLE_LIMIT = 80;

export interface PagePromptContext {
  page: PromptPage;
  /** The page's path inside the space, without its search part: `/tasks/tsk123`. */
  path: string;
  /** The title of the one thing the page is about, once it is loaded. */
  title?: string;
  spaceId?: string;
  /** What a white-label host calls the product. */
  product?: string;
}

export interface PagePrompts {
  /** What the dialog's heading names; absent when nothing short says it. */
  subject?: string;
  /** Under the heading: what copying one of these does. */
  intro: string;
  guide: AgentGuide;
  /** What the prompts are about, for the rare host that cannot name an address. */
  target: string;
  /** Two short requests that change nothing, offered after a plain copy. */
  examples: string[];
  scenarios: NodePrompt[];
}

/** The names the sidebar gives its pages. */
export const promptPageNames = (messages: CoreI18nMessages): Record<NamedPage, string> => ({
  home: messages.nav.home,
  inbox: messages.inbox.title,
  "change-requests": messages.nav.changeRequests,
  comments: messages.nav.comments,
  tasks: messages.nav.tasks,
  assets: messages.nav.assets,
  agents: messages.nav.agents,
  templates: messages.nav.templates,
  search: messages.nav.search,
  playbooks: messages.nav.playbooks,
  activity: messages.nav.activity,
  schedules: messages.nav.schedules,
  archived: messages.trash.title,
  graph: messages.nav.graph,
  apps: messages.nav.apps,
  "embed-links": messages.nav.embedLinks,
  shared: messages.nav.shared,
});

/** One line, so a title cannot push the address away from the sentence that introduces it. */
const cleanTitle = (title: string | undefined): string => {
  const line = title?.replace(/\s+/g, " ").trim() ?? "";
  return line.length > TITLE_LIMIT ? `${line.slice(0, TITLE_LIMIT).trimEnd()}…` : line;
};

export const buildPagePrompts = (
  { page, path, title, spaceId, product = "Busabase" }: PagePromptContext,
  copy: PagePromptCopy,
  names: Record<NamedPage, string>,
): PagePrompts => {
  const name = names[page as NamedPage] as string | undefined;
  const titleTemplate = copy.titled[page as keyof PagePromptCopy["titled"]] as string | undefined;
  const itsTitle = titleTemplate ? cleanTitle(title) : "";
  const target = name
    ? fmt(copy.page, { page: name })
    : titleTemplate && itsTitle
      ? fmt(titleTemplate, { title: itsTitle })
      : copy.things[page as OtherPage];
  const guide: AgentGuide = {
    lead: fmt(copy.lead, { what: target, product }),
    target: { path },
    spaceId,
  };
  const prompts = copy.prompts[page] as Record<string, readonly [label: string, task: string]>;
  const scenarios = Object.entries(PAGE_PROMPTS[page]).map(([key, intent]): NodePrompt => {
    const [label, task] = prompts[key] as readonly [string, string];
    return {
      key: `page:${page}:${key}`,
      tier: "scenario",
      source: "built-in-scenario",
      label,
      group: "",
      body: `${target}\n\n${fillPromptSlots(task)}`,
      ...(hasPromptSlots(task) ? { bodyTemplate: `${target}\n\n${task}` } : {}),
      target,
      guide,
      intent,
    };
  });
  const readOnly = scenarios.filter((prompt) => prompt.intent === "read-only");
  return {
    subject: name ?? (itsTitle || undefined),
    intro: copy.intro,
    guide,
    target,
    examples: readOnly.slice(0, 2).map((prompt) => prompt.label),
    scenarios,
  };
};
