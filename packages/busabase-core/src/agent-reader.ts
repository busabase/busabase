/**
 * Who is reading an ordinary page address: a person, or a person's agent?
 *
 * The rule is one-sided on purpose. An agent that is taken for a person still gets the page, and
 * the page points it at the guide (`AgentGuidePointer`). A person who is taken for an agent would
 * get a screen of instructions, so every doubt is settled as "person".
 *
 * Addresses made for agents (`….skill`, `/join`) are the opposite case and default to the agent:
 * see `isBrowserPageLoad`.
 */

/** Better Auth's cookie, under any prefix (`__Secure-better-auth.session_token`, …). */
const SESSION_COOKIE = /(?:^|;)\s*[^=;]*session_token=[^;\s]/;

/** Fetchers that run because a person asked their assistant to open this address. */
const USER_AGENTS_OF_AGENTS = /\b(?:Claude-User|ChatGPT-User|Perplexity-User|MistralAI-User)\b/i;

/** Search engines, training crawlers and chat apps drawing a link card. They need the page. */
const CRAWLERS_AND_PREVIEWS =
  /bot\b|crawl|spider|slurp|facebookexternalhit|facebookcatalog|slack|discord|telegram|whatsapp|twitter|linkedin|skype|embedly|iframely|preview|unfurl|micromessenger|wechat|weixin|wxwork|wecom|lark|feishu|dingtalk|bytespider|headlesschrome|lighthouse/i;

/** Command-line tools and HTTP libraries, which agents run in a shell. */
const COMMAND_LINE_TOOLS =
  /^(?:curl|wget|httpie|xh|python|httpx|aiohttp|node|undici|axios|got|bun|deno|go-http-client)\b|\bPowerShell\//i;

/** A chat app or search engine reading the address to draw a card or list it. */
export const isCrawlerOrPreview = (headers: Headers): boolean =>
  CRAWLERS_AND_PREVIEWS.test(headers.get("user-agent") ?? "");

export type AgentSignal = "user-agent" | "markdown" | "tool";

const weight = (accept: string, type: string): number => {
  for (const part of accept.toLowerCase().split(",")) {
    const [name, ...params] = part.split(";").map((value) => value.trim());
    if (name !== type) continue;
    const q = params.find((value) => value.startsWith("q="));
    return q ? Number.parseFloat(q.slice(2)) || 0 : 1;
  }
  return 0;
};

/** Which clear sign says this request comes from an agent, or `null` for a person. */
export const readAgentSignal = (headers: Headers): AgentSignal | null => {
  // Signed in through a browser: a person, whatever else the request says.
  if (SESSION_COOKIE.test(headers.get("cookie") ?? "")) return null;
  const userAgent = headers.get("user-agent") ?? "";
  if (USER_AGENTS_OF_AGENTS.test(userAgent)) return "user-agent";
  // Sent by a page that is already open, or a navigation. Node's own `fetch` sends
  // `Sec-Fetch-Mode` too, but never these two.
  if (headers.has("sec-fetch-dest") || headers.has("sec-fetch-site")) return null;
  if (headers.has("upgrade-insecure-requests")) return null;
  if (headers.has("rsc") || headers.has("next-router-prefetch")) return null;

  if (CRAWLERS_AND_PREVIEWS.test(userAgent)) return null;

  const accept = headers.get("accept") ?? "";
  const markdown = weight(accept, "text/markdown");
  if (markdown > 0 && markdown >= weight(accept, "text/html")) return "markdown";
  // Small chat apps draw link cards with these same libraries, and ask for HTML when they do.
  if (COMMAND_LINE_TOOLS.test(userAgent) && !accept.includes("text/html")) return "tool";
  return null;
};

/**
 * The name of a reader that got the page but does not look like a browser: probably an agent this
 * file does not know yet. `null` for browsers, crawlers and everyone `readAgentSignal` recognises.
 *
 * Only for a log line, so the rules above can be extended from what really visits. It is the name
 * alone, because the rest of a `User-Agent` may hold an address or an email.
 */
export const unknownReaderName = (headers: Headers): string | null => {
  if (SESSION_COOKIE.test(headers.get("cookie") ?? "") || readAgentSignal(headers)) return null;
  const isBrowserRequest = [
    "sec-fetch-dest",
    "sec-fetch-site",
    "upgrade-insecure-requests",
    "rsc",
    "next-router-prefetch",
  ].some((name) => headers.has(name));
  const userAgent = headers.get("user-agent") ?? "";
  if (isBrowserRequest || CRAWLERS_AND_PREVIEWS.test(userAgent)) return null;
  // `Mozilla/5.0 (compatible; SomeAgent/1.0; …)`, or `SomeAgent/1.0 …`.
  const named =
    /compatible;\s*([\w.-]{1,40})/i.exec(userAgent) ??
    /^(?!Mozilla\b)([\w.-]{1,40})/i.exec(userAgent);
  if (named) return named[1] ?? null;
  return userAgent ? "browser-like" : "none";
};
