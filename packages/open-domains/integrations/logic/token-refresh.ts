import { isDefinitiveOAuthRejection, isOAuthTokenEndpointError } from "./oauth2-driver";

/** Refresh this long before the provider's stated expiry. */
export const TOKEN_REFRESH_SKEW_MS = 60_000;

export const tokenNeedsRefresh = (
  expiresAt: Date | null | undefined,
  now: number = Date.now(),
  skewMs: number = TOKEN_REFRESH_SKEW_MS,
): boolean => Boolean(expiresAt && expiresAt.getTime() <= now + skewMs);

/**
 * How a broken connection looks to the person and the agent:
 * - `reauthorization_required` — the provider definitively rejected the grant
 *   (or there is nothing to refresh with); only connecting again fixes it.
 * - `temporarily_unavailable` — network error, timeout, 429/5xx or any other
 *   non-definitive token endpoint error; retrying later may work.
 * - `integration_unavailable` — client/configuration problems and anything
 *   unclassified; not the person's grant, not fixed by waiting.
 */
export type IntegrationFailureCode =
  | "reauthorization_required"
  | "temporarily_unavailable"
  | "integration_unavailable";

/**
 * Classifies a failed refresh by the typed `OAuthTokenEndpointError` the OAuth
 * driver throws, never by message text. Local problems before any request (an
 * incomplete manifest, a missing client) are plain errors and land on
 * `integration_unavailable`, not the transient bucket.
 */
export function classifyTokenRefreshFailure(error: unknown): IntegrationFailureCode {
  if (isDefinitiveOAuthRejection(error)) return "reauthorization_required";
  if (!isOAuthTokenEndpointError(error)) return "integration_unavailable";
  if (error.kind === "client_or_config_error") return "integration_unavailable";
  return "temporarily_unavailable";
}
