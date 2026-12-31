import "server-only";

import dns from "node:dns";
import { lookup } from "node:dns/promises";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Agent } from "undici";

export interface SsrfGuardOptions {
  /**
   * Deployment-owned public origins that may reach only their own REST API
   * surface even when split-horizon DNS resolves them to an internal address.
   */
  trustedApiOrigins?: readonly string[];
}

// ── SSRF guard ───────────────────────────────────────────────────────────
//
// Shared by every place this domain performs outbound network I/O on behalf
// of a rule's configuration: `dispatch.ts`'s `performHttpDelivery` (the
// `webhook` / `notify_agent` signed POST) AND `sandbox.ts`'s bridged `fetch`
// (a `run_function` rule's sandboxed code calling out directly). Runs before
// EVERY attempt rather than being duplicated at each call site. Without it, a
// rule's `targetUrl` — validated only as `z.string().url()` at the contract
// layer, which enforces syntax, not destination — lets any actor with API
// access (any space member in the multi-tenant deployment) point delivery at
// cloud metadata (169.254.169.254), localhost, or an internal RFC1918 host,
// then read the response back via the persisted delivery log (or, for
// `run_function`, via its own captured logs/return value). Only plain http(s)
// to an address on the public internet passes.
//
// Same ranges as `packages/previewfile-core/server/http/public-fetch.ts`,
// except 198.18.0.0/15 (benchmarking), left out on purpose: fake-IP proxies,
// common on self-hosted machines, answer every name with it.
const specialPurpose = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this network", incl. the unspecified 0.0.0.0
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT, incl. Alibaba Cloud metadata 100.100.100.200
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, incl. AWS/GCP/Azure metadata 169.254.169.254
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, incl. broadcast
] as const) {
  specialPurpose.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["2001::", 23], // IETF protocol assignments, incl. Teredo
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4: embeds an arbitrary IPv4 address
  ["3fff::", 20], // documentation
] as const) {
  specialPurpose.addSubnet(network, prefix, "ipv6");
}
// Everything routable today is in 2000::/3. Loopback, unique-local, link-local,
// NAT64 and the forms that carry an IPv4 address (::ffff:169.254.169.254) all
// fall outside it, so each is refused however it is spelled.
const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");

/**
 * Whether a literal IPv4/IPv6 address is off limits. Anything that is not an
 * IP address counts as blocked, so a spelling this does not know is refused.
 */
export const isBlockedAddress = (ip: string): boolean => {
  const family = isIP(ip);
  if (family === 4) return specialPurpose.check(ip, "ipv4");
  if (family === 6) return !globalIpv6.check(ip, "ipv6") || specialPurpose.check(ip, "ipv6");
  return true;
};

const privateHostReason = (address: string) =>
  `host resolves to a private/internal address (${address})`;

class PrivateHostError extends Error {}

/**
 * `dns.lookup` for the socket itself: the address checked is the address
 * connected to. The check before the request is a separate lookup, which a
 * hostile name server can answer differently (DNS rebinding).
 */
export const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "");
    const hit = addresses.find(({ address }) => isBlockedAddress(address));
    if (hit) return callback(new PrivateHostError(privateHostReason(hit.address)), "");
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0]?.address ?? "", addresses[0]?.family);
  });
};

const publicOnlyAgent = new Agent({ connect: { lookup: publicOnlyLookup } });

/**
 * Resolves `hostname` via DNS and range-checks EVERY returned address —
 * closes the "attacker registers a hostname that resolves to an internal
 * IP" gap that a literal-IP-only check would miss. If resolution itself
 * fails (typo'd host, transient DNS blip, ...) that's not an SSRF signal —
 * report not-blocked and let `fetch()`'s own resolution + the existing
 * retry/error handling deal with it exactly as before this guard existed.
 */
export const resolveAndCheckHost = async (
  hostname: string,
): Promise<{ blocked: boolean; reason?: string }> => {
  let addresses: { address: string }[];
  try {
    addresses = await lookup(hostname, { all: true });
  } catch {
    return { blocked: false };
  }
  const blockedHit = addresses.find(({ address }) => isBlockedAddress(address));
  if (blockedHit) {
    return { blocked: true, reason: privateHostReason(blockedHit.address) };
  }
  return { blocked: false };
};

/**
 * Test-only escape hatch for the webhook test suite's own local HTTP
 * listener(s), which — like every real SSRF target this guard exists to
 * block — are bound to 127.0.0.1. NEVER settable via rule config or any
 * other user input: only test code (see webhook-orpc.test.ts) sets this env
 * var, and it's only honored when Vitest itself has set `VITEST` (real
 * runtime code paths never set that), so it can't leak into production even
 * if the env var were somehow present there. Exact "host:port" match only —
 * not a blanket bypass — so an SSRF test in the very same run that targets a
 * DIFFERENT 127.0.0.1 port is still correctly blocked.
 */
const isTestAllowlistedTarget = (hostname: string, port: string): boolean => {
  if (!process.env.VITEST) return false;
  const allowlist = process.env.BUSABASE_WEBHOOK_TEST_ALLOW_TARGETS;
  if (!allowlist) return false;
  return allowlist
    .split(",")
    .map((entry) => entry.trim())
    .includes(`${hostname}:${port}`);
};

/**
 * A host application may deliberately route its public API hostname to a
 * private service address. This exception is intentionally narrower than a
 * host or CIDR allowlist: the target must exactly match a deployment-owned
 * origin and stay on its REST API surface.
 */
const isTrustedApiTarget = (
  target: URL,
  trustedOrigins: readonly string[] | undefined,
): boolean => {
  if (!trustedOrigins?.length) return false;
  if (target.pathname !== "/api/v1" && !target.pathname.startsWith("/api/v1/")) return false;

  return trustedOrigins.some((origin) => {
    try {
      const trusted = new URL(origin);
      return (
        (trusted.protocol === "http:" || trusted.protocol === "https:") &&
        trusted.origin === target.origin
      );
    } catch {
      return false;
    }
  });
};

/**
 * The guard itself — parses `urlString` and rejects it (with a human
 * readable `reason`) unless it's a plain http(s) URL pointing somewhere
 * outside the blocked ranges documented above. Called before EVERY delivery
 * attempt by `performHttpDelivery` (not just once outside its retry loop),
 * and before every `fetch()` call the sandbox bridges out of a `run_function`
 * rule's code (see sandbox.ts). The connection is checked again as it is made,
 * by `publicOnlyLookup`.
 */
export const checkUrlIsSafeToFetch = async (
  urlString: string,
  options: SsrfGuardOptions = {},
): Promise<{ blocked: boolean; reason?: string }> => {
  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch {
    return { blocked: true, reason: "target URL could not be parsed" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { blocked: true, reason: `scheme "${parsed.protocol}" is not allowed` };
  }

  if (isTrustedApiTarget(parsed, options.trustedApiOrigins)) return { blocked: false };

  // `URL` keeps the brackets of an IPv6 literal ("[::1]"), and `isIP` does not
  // recognise it with them: it would be looked up as a name, fail to resolve,
  // and pass as "not an SSRF signal" while `fetch` connects to it.
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  if (isTestAllowlistedTarget(hostname, port)) {
    return { blocked: false };
  }

  const lowerHost = hostname.toLowerCase();
  if (lowerHost === "localhost" || lowerHost.endsWith(".localhost")) {
    return { blocked: true, reason: 'host is "localhost"' };
  }

  if (isIP(hostname) !== 0) {
    return isBlockedAddress(hostname)
      ? { blocked: true, reason: `address ${hostname} is a private/internal address` }
      : { blocked: false };
  }

  return resolveAndCheckHost(hostname);
};

const MAX_GUARDED_REDIRECTS = 3;

/** Credentials fetch itself drops when a redirect leaves the origin. */
const CROSS_ORIGIN_DROPPED_HEADERS = ["authorization", "cookie", "proxy-authorization"];

const withoutCredentials = (headers: HeadersInit | undefined): Headers => {
  const copy = new Headers(headers);
  for (const name of CROSS_ORIGIN_DROPPED_HEADERS) copy.delete(name);
  return copy;
};

/**
 * `fetch` that runs `checkUrlIsSafeToFetch` on the first URL AND on every
 * redirect target. A plain `fetch` follows redirects on its own, so a public
 * URL that answers `302 Location: http://169.254.169.254/` would otherwise
 * walk straight past a check made only on the first URL.
 *
 * Redirects follow fetch's own rules: 303 (and 301/302 after a POST) become a
 * GET without a body; 307/308 repeat the request as-is; a hop to another
 * origin drops `Authorization`, `Cookie`, and `Proxy-Authorization`, so a
 * workflow step's key is not handed to whoever it redirects to. Returns
 * `{ blocked }` instead of a response when any hop is refused.
 */
export const fetchWithSsrfGuard = async (
  url: string,
  init: RequestInit,
  options: SsrfGuardOptions = {},
): Promise<{ blocked: true; reason: string } | { blocked: false; response: Response }> => {
  let target = url;
  let request: RequestInit = { ...init, redirect: "manual" };
  for (let hop = 0; ; hop += 1) {
    const safety = await checkUrlIsSafeToFetch(target, options);
    if (safety.blocked) {
      return { blocked: true, reason: safety.reason ?? "target is not allowed" };
    }
    let response: Response;
    try {
      // The deployment's own API may resolve to a private address; nothing else may.
      response = await fetch(
        target,
        isTrustedApiTarget(new URL(target), options.trustedApiOrigins)
          ? request
          : ({ ...request, dispatcher: publicOnlyAgent } as RequestInit),
      );
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      if (cause instanceof PrivateHostError) return { blocked: true, reason: cause.message };
      throw error;
    }
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) {
      return { blocked: false, response };
    }
    if (hop >= MAX_GUARDED_REDIRECTS) {
      return { blocked: false, response };
    }
    await response.body?.cancel().catch(() => {});
    const next = new URL(location, target);
    if (next.origin !== new URL(target).origin) {
      request = { ...request, headers: withoutCredentials(request.headers) };
    }
    target = next.toString();
    const method = (request.method ?? "GET").toUpperCase();
    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && method === "POST")
    ) {
      const { body: _dropped, ...rest } = request;
      request = { ...rest, method: "GET" };
    }
  }
};
