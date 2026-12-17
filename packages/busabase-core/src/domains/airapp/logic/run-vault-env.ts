import { readContextVaultRuntimeEnvForNames } from "../../../context";
import { declaredVaultNames } from "../utils/airapp-runtime-descriptor";

/**
 * The Vault values a remote AirApp run starts with: the names its
 * `airapp.json` declares under `vault`, read in the caller's request context.
 * On a host that requires named reads (Cloud, for an API key) an app that
 * declares nothing receives nothing. Returns a copy, so a later change to the
 * context cannot reach a run that already started.
 */
export const readRemoteRunVaultEnv = async (
  files: Record<string, unknown>,
): Promise<Record<string, string>> => ({
  ...(await readContextVaultRuntimeEnvForNames(declaredVaultNames(files))),
});
