/**
 * One address, two readers: an agent gets plain-text instructions, a person gets a page.
 *
 * Two kinds of address, with opposite defaults:
 * - made for agents (`….skill`, `/join`, `/t/<id>.skill`): the guide, unless a browser is
 *   clearly loading a page (`isBrowserPageLoad`);
 * - a page (`/dashboard/…`, `/invite/join/…`, `/sign-in`): the page, unless the reader is
 *   clearly an agent (`readAgentSignal`).
 */

import {
  type AgentSignal,
  isCrawlerOrPreview,
  readAgentSignal,
  unknownReaderName,
} from "./agent-reader";
import { parseNodeSkillUrl, parseWorkspacePath, workspacePagePath } from "./node-skill-url";
import { buildWorkspaceGuideMarkdown } from "./workspace-guide";

export { isCrawlerOrPreview };

/**
 * Only a real browser page load goes to the human page: agent fetchers often send
 * `Accept: text/html` too, and they need the guide. Browsers mark a page load with
 * `Sec-Fetch-Mode: navigate` + `Sec-Fetch-Dest: document` — but only to a secure
 * origin, so on a plain-http deployment (self-hosted, local) there is no
 * `Sec-Fetch-*` at all; there, a navigation still carries
 * `Upgrade-Insecure-Requests: 1` with an HTML `Accept`, which fetch libraries and
 * curl do not send.
 */
export function isBrowserPageLoad(headers: Headers): boolean {
  const mode = headers.get("sec-fetch-mode");
  if (mode) return mode === "navigate" && headers.get("sec-fetch-dest") === "document";
  return (
    headers.get("upgrade-insecure-requests") === "1" &&
    (headers.get("accept") ?? "").includes("text/html")
  );
}

export const agentGuideResponse = (markdown: string, status = 200): Response =>
  new Response(markdown, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      // One address answers a browser and an agent differently.
      Vary: "Sec-Fetch-Mode, Sec-Fetch-Dest, Accept, Upgrade-Insecure-Requests, User-Agent, Cookie",
      // Instructions for an agent, not a page to find in search.
      "X-Robots-Tag": "noindex",
    },
  });

export const agentGuideRedirect = (site: string, path: string): Response =>
  new Response(null, {
    status: 302,
    headers: { Location: new URL(path, site).toString(), "Cache-Control": "no-store" },
  });

/** `?view=guide` on any page address shows what an agent reads there, to anyone. */
export const AGENT_GUIDE_VIEW = "guide";

/** Why the guide was served: the address asked for it, or the reader looked like an agent. */
export type AgentGuideReason = "skill-address" | "preview" | AgentSignal;

/**
 * Whether a request for an ordinary page should get the agent's version instead, and why.
 * `null` means the page, which is also the answer to every doubt.
 */
export const agentVersionReason = (
  request: Pick<Request, "headers" | "method">,
  searchParams: URLSearchParams,
): AgentGuideReason | null => {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  if (searchParams.get("view") === AGENT_GUIDE_VIEW) return "preview";
  return readAgentSignal(request.headers);
};

/** One line per guide served, for counting. Which page it was, never whose or which one. */
export const logAgentGuide = (address: string, reason: AgentGuideReason): void => {
  console.info(`[agent-guide] address=${address} reason=${reason}`);
};

/** One line per page served to a reader that may be an agent we do not recognise. */
export const logUnknownReader = (address: string, headers: Headers): void => {
  const name = unknownReaderName(headers);
  if (name) console.info(`[agent-guide] address=${address} missed=${name}`);
};

/**
 * Answer a workspace address for an agent, or `null` when the page should be served. The host
 * passes the canonical `/dashboard/<space>/…` path and the origin agents should connect to.
 */
export const respondToWorkspaceAddress = (
  request: Pick<Request, "headers" | "method">,
  options: {
    pathname: string;
    searchParams: URLSearchParams;
    site: string;
    mode: "local" | "cloud";
  },
): Response | null => {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const { pathname, searchParams, site, mode } = options;

  const skillTarget = parseNodeSkillUrl(pathname, searchParams);
  if (skillTarget) {
    if (isBrowserPageLoad(request.headers)) {
      return agentGuideRedirect(site, workspacePagePath(skillTarget));
    }
    logAgentGuide(skillTarget.address, "skill-address");
    return agentGuideResponse(buildWorkspaceGuideMarkdown({ site, mode, target: skillTarget }));
  }

  const reason = agentVersionReason(request, searchParams);
  const target = parseWorkspacePath(pathname, searchParams);
  if (!target) return null;
  if (!reason) {
    logUnknownReader(target.address, request.headers);
    return null;
  }
  logAgentGuide(target.address, reason);
  return agentGuideResponse(
    buildWorkspaceGuideMarkdown({ site, mode, target, plainAddress: true }),
  );
};
