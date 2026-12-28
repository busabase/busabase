import { DEFAULT_BASE_URL } from "busabase-sdk";
import { loadDotEnvFile } from "./config-file.js";
import { applyOtherBrandPreferences, withOtherBrandEnv } from "./other-brand-env.js";

const PREFIXES = ["BUSABASE", "VIKABASE"] as const;
applyOtherBrandPreferences(process.env, PREFIXES);

export function readConnection(baseUrl?: string, { otherBrand = true } = {}) {
  const file = loadDotEnvFile();
  const env = otherBrand ? withOtherBrandEnv(process.env, file, PREFIXES, baseUrl) : process.env;
  const BASE_URL = baseUrl ?? env.BUSABASE_BASE_URL ?? file.BUSABASE_BASE_URL ?? DEFAULT_BASE_URL;
  const API_KEY = env.BUSABASE_API_KEY ?? file.BUSABASE_API_KEY;
  return { API_KEY, BASE_URL, env, file, envPrefix: env === process.env ? undefined : PREFIXES[1] };
}
