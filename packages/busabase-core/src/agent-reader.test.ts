import { describe, expect, it } from "vitest";
import { isCrawlerOrPreview, readAgentSignal, unknownReaderName } from "./agent-reader";

const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const HTML = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const signal = (headers: Record<string, string>) => readAgentSignal(new Headers(headers));

describe("a person never gets the agent's version", () => {
  it.each<[string, Record<string, string>]>([
    [
      "a browser over https",
      {
        "user-agent": CHROME,
        accept: HTML,
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
    ],
    [
      "a browser over plain http",
      { "user-agent": CHROME, accept: HTML, "upgrade-insecure-requests": "1" },
    ],
    ["an old browser that sends neither", { "user-agent": CHROME, accept: HTML }],
    ["no headers at all", {}],
    ["an unknown client", { "user-agent": "SomethingNew/1.0", accept: "*/*" }],
    [
      "WeChat's built-in browser",
      { "user-agent": `${CHROME} MicroMessenger/8.0.50 WeChat/arm64 Language/zh_CN`, accept: HTML },
    ],
    ["the app loading the next page", { "user-agent": CHROME, accept: "text/markdown", rsc: "1" }],
    ["the app prefetching", { accept: "text/markdown", "next-router-prefetch": "1" }],
    [
      "a fetch from an open page",
      {
        "user-agent": CHROME,
        accept: "text/markdown",
        "sec-fetch-site": "same-origin",
        "sec-fetch-dest": "empty",
      },
    ],
    [
      "someone signed in, whatever else is sent",
      {
        "user-agent": "curl/8.5.0",
        accept: "text/markdown",
        cookie: "a=1; __Secure-better-auth.session_token=x.y",
      },
    ],
  ])("%s", (_, headers) => {
    expect(signal(headers)).toBeNull();
  });
});

describe("link cards and search engines keep the page", () => {
  it.each([
    "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
    "facebookexternalhit/1.1",
    "WhatsApp/2.23.20.0",
    "TelegramBot (like TwitterBot)",
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)",
    "Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
    "Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)",
    "Mozilla/5.0 (compatible; Feishu-LinkPreview/1.0)",
    "DingTalkBot-LinkService/1.0",
  ])("%s", (userAgent) => {
    expect(signal({ "user-agent": userAgent, accept: "*/*" })).toBeNull();
    expect(signal({ "user-agent": userAgent, accept: "text/markdown, */*" })).toBeNull();
  });

  it("a small chat app that uses an HTTP library and asks for HTML", () => {
    expect(signal({ "user-agent": "python-requests/2.32.3", accept: "text/html" })).toBeNull();
    expect(signal({ "user-agent": "axios/1.7.2", accept: HTML })).toBeNull();
  });
});

describe("clear agents", () => {
  it.each<[string, Record<string, string>, string]>([
    [
      "Claude Code's web fetch",
      {
        "user-agent": "Claude-User (claude-code/2.1; +https://support.anthropic.com/)",
        accept: "text/markdown, text/html, */*",
      },
      "user-agent",
    ],
    [
      "ChatGPT opening a link for its user",
      {
        "user-agent":
          "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot",
        accept: HTML,
      },
      "user-agent",
    ],
    [
      "a fetcher that prefers Markdown",
      { "user-agent": CHROME, accept: "text/markdown, text/html;q=0.9" },
      "markdown",
    ],
    ["curl", { "user-agent": "curl/8.5.0", accept: "*/*" }, "tool"],
    ["Python", { "user-agent": "python-requests/2.32.3", accept: "*/*" }, "tool"],
    ["Python's own client", { "user-agent": "Python-urllib/3.12" }, "tool"],
    ["Node's fetch", { "user-agent": "node", accept: "*/*", "sec-fetch-mode": "cors" }, "tool"],
    [
      "PowerShell on Windows",
      {
        "user-agent":
          "Mozilla/5.0 (Windows NT 10.0; Microsoft Windows 10.0.26100; en-US) PowerShell/7.5.0",
      },
      "tool",
    ],
  ])("%s", (_, headers, expected) => {
    expect(signal(headers)).toBe(expected);
  });

  it("does not count a Markdown type that is refused or comes second", () => {
    expect(signal({ "user-agent": CHROME, accept: "text/html, text/markdown;q=0.5" })).toBeNull();
    expect(signal({ "user-agent": CHROME, accept: "text/markdown;q=0" })).toBeNull();
  });
});

describe("naming a reader we may have missed", () => {
  const name = (headers: Record<string, string>) => unknownReaderName(new Headers(headers));

  it.each([
    ["SomeAgent/1.0 (+mailto:ops@example.com)", "SomeAgent"],
    ["Mozilla/5.0 (compatible; NewAssistant-User/2.1; +https://example.com)", "NewAssistant-User"],
    [CHROME, "browser-like"],
    ["", "none"],
  ])("%s → %s", (userAgent, expected) => {
    expect(name({ "user-agent": userAgent, accept: HTML })).toBe(expected);
  });

  it("stays silent for browsers, signed-in people, crawlers and agents that got the guide", () => {
    expect(name({ "user-agent": CHROME, "sec-fetch-dest": "document" })).toBeNull();
    expect(name({ "user-agent": CHROME, "upgrade-insecure-requests": "1" })).toBeNull();
    expect(name({ "user-agent": "X/1", cookie: "better-auth.session_token=a" })).toBeNull();
    expect(name({ "user-agent": "Slackbot-LinkExpanding 1.0" })).toBeNull();
    expect(name({ "user-agent": "curl/8.5.0", accept: "*/*" })).toBeNull();
  });
});

describe("who draws a card for a link", () => {
  const draws = (userAgent?: string) =>
    isCrawlerOrPreview(new Headers(userAgent ? { "user-agent": userAgent } : {}));

  it.each([
    "facebookexternalhit/1.1",
    "WhatsApp/2.23.20.0",
    "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
    "TelegramBot (like TwitterBot)",
  ])("%s does", (userAgent) => {
    expect(draws(userAgent)).toBe(true);
  });

  it.each([CHROME, "curl/8.5.0", "Claude-User/1.0", undefined])("%s does not", (userAgent) => {
    expect(draws(userAgent)).toBe(false);
  });
});
