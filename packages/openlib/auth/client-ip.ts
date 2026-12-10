import "server-only";

/**
 * Client-IP resolution for auth rate limiting.
 *
 * Rate limits are keyed by client IP, so *whoever controls the IP header
 * controls the limiter*. A single `X-Forwarded-For: <random>` per request turns
 * "5 sign-ins per minute" into "unlimited sign-ins per minute" — that is a
 * credential-stuffing bypass, not a cosmetic detail.
 *
 * There is no way for the app to tell a header written by its own edge from one
 * written by the caller: both arrive as ordinary request headers. So the rule is
 * that only values the edge is known to overwrite may be trusted:
 *
 * - `x-real-client-ip` — set by our edge, and stripped from the inbound request
 *   first (see `withTrustedClientIp`), so a caller cannot forge it.
 * - `x-forwarded-for` — trusted only when explicitly opted into with
 *   `<APP>_TRUST_X_FORWARDED_FOR=true`, for deployments whose proxy appends to
 *   it and does not set a dedicated header.
 * - `cloudfront-viewer-address` — only when the deployment is known to sit
 *   behind our CloudFront (`TRUST_CLOUDFRONT_VIEWER_ADDRESS=true`, or an app
 *   that passes `trustCloudFront: true`). Elsewhere a client can send it.
 * - `cf-connecting-ip` — only when the deployment is known to sit behind
 *   Cloudflare (`TRUST_CF_CONNECTING_IP=true`), which overwrites it on every
 *   request. sandock.ai is served through Cloudflare, not CloudFront.
 *
 * With no trusted header the limiter falls back to its non-IP key instead of
 * trusting an attacker-supplied value.
 */

export const TRUSTED_CLIENT_IP_HEADER = "x-real-client-ip";
export const CLOUDFRONT_VIEWER_ADDRESS_HEADER = "cloudfront-viewer-address";
export const CLOUDFLARE_CONNECTING_IP_HEADER = "cf-connecting-ip";
const FORWARDED_FOR_HEADER = "x-forwarded-for";

/**
 * Strip the port from an `ip:port` value. CloudFront sends `198.51.100.7:443`
 * for IPv4 and `2001:db8::1:443` (no brackets) or `[2001:db8::1]:443` for IPv6,
 * so "cut at the last colon" is only right for IPv4 and bracketed IPv6. A bare
 * IPv6 with no port must be returned whole.
 */
export const stripPort = (value: string): string => {
  const trimmed = value.trim();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(trimmed);
  if (bracketed) return bracketed[1] ?? "";
  const colons = trimmed.split(":").length - 1;
  if (colons === 0) return trimmed;
  if (colons === 1) return trimmed.slice(0, trimmed.lastIndexOf(":"));
  // Unbracketed IPv6. CloudFront appends `:port`; the address itself has at
  // most 7 colons, so an 8th means the last group is the port.
  return colons >= 8 ? trimmed.slice(0, trimmed.lastIndexOf(":")) : trimmed;
};

/**
 * Whether `cloudfront-viewer-address` may be believed.
 *
 * Only true for a deployment that really sits behind our CloudFront, which sets
 * the header itself. Anywhere else (self-hosted, another CDN, direct access) a
 * client can send it and choose its own rate-limit key and audit IP — the same
 * trap busabase-cloud hit on self-hosted (see its `request-ip.ts`). Opt-in via
 * `TRUST_CLOUDFRONT_VIEWER_ADDRESS=true`, or per call for an app that is
 * CloudFront-only by construction.
 */
export const isCloudFrontViewerAddressTrusted = (
  env: Record<string, string | undefined> = process.env,
): boolean => env.TRUST_CLOUDFRONT_VIEWER_ADDRESS?.trim().toLowerCase() === "true";

/**
 * Whether `cf-connecting-ip` may be believed.
 *
 * Cloudflare overwrites this header on every proxied request, so behind
 * Cloudflare it is the one client address a caller cannot choose. Anywhere
 * else it is an ordinary request header. Without it, a Cloudflare deployment
 * has no trusted address at all and every visitor shares one rate-limit bucket
 * per path — five failed sign-ins anywhere lock everyone out of sign-in.
 * Opt-in via `TRUST_CF_CONNECTING_IP=true`.
 */
export const isCloudflareConnectingIpTrusted = (
  env: Record<string, string | undefined> = process.env,
): boolean => env.TRUST_CF_CONNECTING_IP?.trim().toLowerCase() === "true";

export const getCloudflareConnectingIp = (headers: Headers | null | undefined): string | null =>
  headers?.get(CLOUDFLARE_CONNECTING_IP_HEADER)?.trim() || null;

export const getCloudFrontViewerIp = (headers: Headers | null | undefined): string | null => {
  if (!headers) return null;
  const viewerAddress = headers.get(CLOUDFRONT_VIEWER_ADDRESS_HEADER);
  if (viewerAddress === null) return null;
  return stripPort(viewerAddress) || null;
};

export const isForwardedForTrusted = (
  env: Record<string, string | undefined> = process.env,
): boolean =>
  env.TRUST_X_FORWARDED_FOR?.trim().toLowerCase() === "true" ||
  env.BETTER_AUTH_TRUST_X_FORWARDED_FOR?.trim().toLowerCase() === "true";

/**
 * Headers Better Auth may read the client IP from, in priority order.
 *
 * `x-forwarded-for` is deliberately last **and opt-in**: including it
 * unconditionally is the bypass described above.
 */
export const resolveIpAddressHeaders = (
  env: Record<string, string | undefined> = process.env,
): string[] => [
  // `withTrustedClientIp` already copied a *trusted* CloudFront address into
  // this header; the raw CloudFront header is never read directly.
  TRUSTED_CLIENT_IP_HEADER,
  ...(isForwardedForTrusted(env) ? [FORWARDED_FOR_HEADER] : []),
];

export interface TrustedClientIpOptions {
  /**
   * Believe `cloudfront-viewer-address`. Defaults to
   * `isCloudFrontViewerAddressTrusted(env)`; an app that is only ever deployed
   * behind our CloudFront can pass `true`.
   */
  trustCloudFront?: boolean;
  /**
   * Believe `cf-connecting-ip`. Defaults to `isCloudflareConnectingIpTrusted(env)`.
   */
  trustCloudflare?: boolean;
}

/**
 * Rewrite the request headers into the form the auth layer is allowed to trust:
 *
 * 1. Any caller-supplied `x-real-client-ip` is removed.
 * 2. If a trusted edge supplied an authoritative address (CloudFront or
 *    Cloudflare), it is written back as `x-real-client-ip`.
 * 3. When such an authoritative address exists, `x-forwarded-for` is removed so
 *    a forged chain cannot outrank it (and so the value can never be mistaken
 *    for trusted downstream).
 *
 * Mutates and returns the same `Request`, matching the previous behaviour.
 */
export const withTrustedClientIp = (
  request: Request,
  env: Record<string, string | undefined> = process.env,
  options: TrustedClientIpOptions = {},
): Request => {
  const trustCloudFront = options.trustCloudFront ?? isCloudFrontViewerAddressTrusted(env);
  const trustCloudflare = options.trustCloudflare ?? isCloudflareConnectingIpTrusted(env);
  const edgeIp =
    (trustCloudFront ? getCloudFrontViewerIp(request.headers) : null) ??
    (trustCloudflare ? getCloudflareConnectingIp(request.headers) : null);

  request.headers.delete(TRUSTED_CLIENT_IP_HEADER);
  // An untrusted edge header is never read, but it is also dropped so no
  // downstream consumer (Better Auth included) can be configured to pick it up.
  if (!trustCloudFront) request.headers.delete(CLOUDFRONT_VIEWER_ADDRESS_HEADER);
  if (!trustCloudflare) request.headers.delete(CLOUDFLARE_CONNECTING_IP_HEADER);
  if (edgeIp !== null) {
    request.headers.set(TRUSTED_CLIENT_IP_HEADER, edgeIp);
    request.headers.delete(FORWARDED_FOR_HEADER);
  } else if (!isForwardedForTrusted(env)) {
    // No authoritative header, and XFF is not trusted: drop it, otherwise the
    // limiter would key on a value the caller chose.
    request.headers.delete(FORWARDED_FOR_HEADER);
  }

  return request;
};
