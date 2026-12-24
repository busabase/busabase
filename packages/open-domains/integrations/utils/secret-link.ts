import type { McpSecretLinkProvider } from "../types/provider";
import { IntegrationConnectionConfigError } from "./connection-config";

/**
 * An MCP URL without whatever in it could be a key (query, user info,
 * fragment), safe to store in the clear and show. A URL that carries none of
 * these comes back exactly as given.
 */
export function redactSecretUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  if (!url.search && !url.username && !url.password) return value;
  url.search = "";
  url.hash = "";
  url.username = "";
  url.password = "";
  return url.toString();
}

/** `text` with every query value of `secretUrl` blanked, for messages a person or agent reads. */
export function scrubUrlSecrets(text: string, secretUrl: string | undefined): string {
  if (!secretUrl) return text;
  let result = text;
  for (const [, value] of new URL(secretUrl).searchParams) {
    if (value.length < 4) continue;
    result = result.replaceAll(value, "***").replaceAll(encodeURIComponent(value), "***");
  }
  return result;
}

/**
 * The provider's MCP link out of what a person pasted: the link itself, or the
 * whole config block that contains it. Throws `IntegrationConnectionConfigError`
 * with a message fit to show them.
 */
export function parseSecretLink(provider: McpSecretLinkProvider, pasted: string): string {
  for (const [candidate] of pasted.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    // Compared after parsing, so `https://host@elsewhere/` cannot pass as `https://host/`.
    if (url.href.startsWith(provider.linkPrefix) && url.searchParams.get(provider.keyParameter)) {
      url.hash = "";
      return url.href;
    }
  }
  throw new IntegrationConnectionConfigError(
    `That is not a ${provider.displayName} MCP link. It starts with ${provider.linkPrefix} and ends with ?${provider.keyParameter}=…`,
  );
}

/** The service a gateway link is for (`doc`, `todo`), when the path says. */
export function secretLinkService(provider: McpSecretLinkProvider, link: string): string | null {
  if (!provider.servicePattern) return null;
  return new URL(link).pathname.match(new RegExp(provider.servicePattern))?.[1] ?? null;
}

/** Whether a tool result says the link's key was not accepted (an `errcode` in its JSON text). */
export function isKeyRejectedResult(provider: McpSecretLinkProvider, content: unknown): boolean {
  const codes = provider.keyCheck?.errorCodes;
  if (!codes || !Array.isArray(content)) return false;
  return content.some((block) => {
    const text = (block as { text?: unknown } | null)?.text;
    if (typeof text !== "string") return false;
    try {
      return codes.includes((JSON.parse(text) as { errcode?: unknown } | null)?.errcode as number);
    } catch {
      return false;
    }
  });
}
