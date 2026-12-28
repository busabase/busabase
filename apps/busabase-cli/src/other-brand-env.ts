import { readConnectionEnv, sameBaseUrl } from "busabase-sdk";

type Env = NodeJS.ProcessEnv;
/** This CLI's own prefix, then the other product's. */
type Prefixes = readonly [string, string];

/**
 * Both CLIs understand `BUSABASE_*` and `VIKABASE_*`. For the connection, the order is:
 * this CLI's own variables, the account saved by its `login`, then the other product's
 * variables. A saved account outranks them so that someone who uses both products and
 * exports one set does not have the other CLI quietly write to the wrong server.
 */
export function withOtherBrandEnv(
  env: Env,
  file: Record<string, string>,
  prefixes: Prefixes,
  baseUrl?: string,
): Env {
  const { values, fallback } = readConnectionEnv(env, prefixes);
  const [own] = prefixes;
  if (!fallback || !values.BASE_URL || file[`${own}_API_KEY`]) return env;
  const host = baseUrl ?? file[`${own}_BASE_URL`];
  if (host && !sameBaseUrl(host, values.BASE_URL)) return env;
  const mapped = Object.entries(values).map(([name, value]) => [`${own}_${name}`, value]);
  return { ...env, ...Object.fromEntries(mapped) };
}

/**
 * Settings that are not tied to an account work under either prefix. `*_PROFILE` and
 * `*_CONFIG` are left out: they name credential files, and each CLI keeps its own.
 */
export function applyOtherBrandPreferences(env: Env, [own, other]: Prefixes): void {
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith(`${other}_`)) continue;
    const name = key.slice(other.length + 1);
    if (/^(?:NO_[A-Z_]+|AGENT|PLAYBOOK)$/.test(name)) env[`${own}_${name}`] ??= value;
  }
}
