import { normalizeBaseUrl } from "./url.js";

/** Environment prefixes in priority order: this package's own product first. */
export const CONNECTION_ENV_PREFIXES = ["BUSABASE", "VIKABASE"] as const;

type Env = Record<string, string | undefined>;
type Prefixes = readonly [string, string] | readonly ["BUSABASE", "VIKABASE"];

/** Where to connect and as whom, read from one product's variables. */
export interface ConnectionEnv {
  BASE_URL?: string;
  API_KEY?: string;
  SPACE_ID?: string;
  WEB_URL?: string;
}

const read = (env: Env, prefix: string): ConnectionEnv => ({
  BASE_URL: env[`${prefix}_BASE_URL`] || undefined,
  API_KEY: env[`${prefix}_API_KEY`] || undefined,
  SPACE_ID: env[`${prefix}_SPACE_ID`] || undefined,
  WEB_URL: env[`${prefix}_WEB_URL`] || undefined,
});

/**
 * Read `BUSABASE_*` or `VIKABASE_*`, whichever product's set comes first in `prefixes`.
 *
 * The first set present is used whole. Filling gaps name by name would pair one product's
 * key with the other's server. For the same reason the second set counts only when it
 * names its server: a bare key belongs to its own product's default host.
 */
export function readConnectionEnv(
  env: Env,
  prefixes: Prefixes = CONNECTION_ENV_PREFIXES,
): { values: ConnectionEnv; fallback: boolean } {
  const own = read(env, prefixes[0]);
  if (own.BASE_URL || own.API_KEY || own.SPACE_ID) return { values: own, fallback: false };
  const other = read(env, prefixes[1]);
  return other.BASE_URL ? { values: other, fallback: true } : { values: own, fallback: false };
}

/** Whether two base URLs name the same server. */
export const sameBaseUrl = (a: string, b: string): boolean =>
  normalizeBaseUrl(a) === normalizeBaseUrl(b);
