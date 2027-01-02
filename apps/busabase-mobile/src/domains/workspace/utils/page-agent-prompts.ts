import { matchAgentAddress, WORKSPACE_ADDRESSES } from "busabase-core/agent-addresses";
import type { NodePrompt } from "busabase-core/dashboard/node-agent-prompts";
import { type AgentGuideHost, renderAgentGuide } from "busabase-core/dashboard/node-guide";
import { buildPagePrompts, promptPageNames } from "busabase-core/dashboard/page-prompts";
import { isPromptPage, type PromptPage } from "busabase-core/dashboard/page-prompts/catalog";
import { copy as copyEn } from "busabase-core/dashboard/page-prompts/en";
import { copy as copyZhCN } from "busabase-core/dashboard/page-prompts/zh-CN";
import { coreMessagesEn } from "busabase-core/i18n/messages";
import { dashboardZhCN } from "busabase-core/i18n/zh-CN";
import type { BusabaseConnection } from "~/connection/types";
import type { Locale } from "~/i18n/messages";

/** Screens about one thing, by the name the same page has on the web. */
const DETAIL_PAGES: Record<string, string> = {
  "change-requests": "inbox",
  agents: "agents",
  asset: "assets",
  members: "members",
  tasks: "tasks",
  templates: "templates",
};

interface PromptScreen {
  page: PromptPage;
  /** Where the same page is on the web, inside the space. */
  path: string;
}

const webPathOf = (pathname: string, tab?: string): string | null => {
  const [root, name, ...rest] = pathname.split("/").filter(Boolean);
  if (!root || !name) return null;
  if (root === "drawer") {
    if (rest.length > 0) return null;
    return name === "tasks" && tab === "personal" ? "/tasks/personal" : `/${name}`;
  }
  // The form for a new task is not a task.
  if (!DETAIL_PAGES[root] || (root === "tasks" && name === "new")) return null;
  if (rest.length === 0) return `/${DETAIL_PAGES[root]}/${name}`;
  return root === "change-requests" && rest[0] === "operations"
    ? `/inbox/${name}/${rest[1]}`
    : null;
};

/** The page whose prompts a screen offers; `null` for a node, which has its own, and for settings. */
export const promptScreen = (pathname: string, tab?: string): PromptScreen | null => {
  const path = webPathOf(pathname, tab);
  const match = path ? matchAgentAddress(WORKSPACE_ADDRESSES, path) : null;
  return path && match && isPromptPage(match.address.id) ? { page: match.address.id, path } : null;
};

/** The address an agent can open, or `null` where there is none to give: the shared demo. */
export const promptHost = (
  connection: Pick<BusabaseConnection, "mode" | "serverUrl" | "selectedSpace">,
): AgentGuideHost | null => {
  if (connection.mode === "demo") return null;
  if (connection.mode === "self-hosted") {
    return { edition: "desktop", origin: connection.serverUrl };
  }
  const spaceId = connection.selectedSpace?.id;
  return spaceId ? { edition: "cloud", origin: connection.serverUrl, spaceId } : null;
};

/** The shared page prompts in the app's language, as this phone shows and copies them. */
export const buildScreenPrompts = (screen: PromptScreen, host: AgentGuideHost, locale: Locale) => {
  const [copy, messages] =
    locale === "zh-CN" ? [copyZhCN, dashboardZhCN] : [copyEn, coreMessagesEn];
  const { subject, intro, guide, target, scenarios } = buildPagePrompts(
    { ...screen, spaceId: host.spaceId },
    copy,
    promptPageNames(messages),
  );
  const opening = renderAgentGuide(guide, host) ?? target;
  return {
    subject,
    intro,
    scenarios,
    /** The request, opened by the page's address instead of only its name. */
    textOf: (prompt: NodePrompt) => `${opening}${prompt.body.slice(target.length)}`,
  };
};
