import type { AcpToolCallBlock } from "@acp-ui/core/reduce";

export interface AcpSearchResult {
  title: string;
  url: string;
  snippet?: string;
}

export interface AcpSearchPresentation {
  query?: string;
  results: AcpSearchResult[];
}

const MAX_RESULTS = 32;
const MAX_TITLE_LENGTH = 256;
const MAX_URL_LENGTH = 2048;
const MAX_SNIPPET_LENGTH = 512;
const SEARCH_ACTIONS = new Set(["search", "open_page", "find_in_page"]);

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const text = (value: unknown, maxLength: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
};

function safeHttpUrl(value: unknown): string | undefined {
  const input = text(value, MAX_URL_LENGTH);
  if (!input) return undefined;
  try {
    const url = new URL(input);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.username || url.password) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

function resultFrom(value: unknown): AcpSearchResult | undefined {
  const item = record(value);
  if (!item) return undefined;
  const url = safeHttpUrl(item.url ?? item.uri ?? item.sourceUrl ?? item.pageURL);
  if (!url) return undefined;
  return {
    title: text(item.title ?? item.name, MAX_TITLE_LENGTH) ?? url,
    url,
    ...(text(item.snippet ?? item.description, MAX_SNIPPET_LENGTH)
      ? { snippet: text(item.snippet ?? item.description, MAX_SNIPPET_LENGTH) }
      : {}),
  };
}

function queryFrom(input: unknown): string | undefined {
  const value = record(input);
  return text(value?.query ?? value?.pattern ?? value?.task, MAX_TITLE_LENGTH);
}

function appendResults(results: AcpSearchResult[], seen: Set<string>, values: unknown): void {
  if (!Array.isArray(values)) return;
  for (const value of values) {
    if (results.length >= MAX_RESULTS) return;
    const result = resultFrom(value);
    if (!result || seen.has(result.url)) continue;
    seen.add(result.url);
    results.push(result);
  }
}

function resourceLinkResult(value: unknown): AcpSearchResult | undefined {
  const item = record(value);
  if (!item) return undefined;
  if (item.type === "resource_link") return resultFrom(item);
  if (item.type === "content") {
    const content = record(item.content);
    return content?.type === "resource_link" ? resultFrom(content) : undefined;
  }
  return undefined;
}

/**
 * Extract only structured web-search facts. This runs after a tool row opens,
 * so a collapsed transcript never walks or stringifies a provider envelope.
 */
export function extractAcpSearchPresentation(block: AcpToolCallBlock): AcpSearchPresentation {
  const metadata = record(block._meta?.["codebuddy.ai/rawResponse"]);
  const rawOutput = record(block.rawOutput);
  const action = record(rawOutput?.action);
  const actionType = text(action?.type, 32);
  const structuredCodeBuddy = metadata?.type === "web_search_tool_result";
  const structuredAction = actionType ? SEARCH_ACTIONS.has(actionType) : false;
  const contentResults = block.content?.map(resourceLinkResult).filter(Boolean) as
    | AcpSearchResult[]
    | undefined;
  if (
    block.toolKind !== "search" &&
    !structuredCodeBuddy &&
    !structuredAction &&
    !contentResults?.length
  )
    return { results: [] };

  const results: AcpSearchResult[] = [];
  const seen = new Set<string>();
  appendResults(results, seen, metadata?.results);
  appendResults(results, seen, action?.sources);
  appendResults(results, seen, rawOutput?.sources);
  appendResults(results, seen, rawOutput?.results);
  appendResults(results, seen, contentResults);
  if (actionType === "open_page") {
    const page = resultFrom({ url: action?.url, title: action?.title ?? action?.url });
    if (page && !seen.has(page.url) && results.length < MAX_RESULTS) {
      seen.add(page.url);
      results.push(page);
    }
  }
  const query =
    text(metadata?.query, MAX_TITLE_LENGTH) ??
    queryFrom(action) ??
    queryFrom(block.rawInput) ??
    (structuredAction || structuredCodeBuddy ? text(block.title, MAX_TITLE_LENGTH) : undefined);
  return { ...(query ? { query } : {}), results };
}
