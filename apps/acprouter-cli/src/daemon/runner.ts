import { readDeviceConfig, resolveAcprouterHome } from "../config";
import { resolveCliVersion } from "../version";
import { runBackgroundProcess } from "./background-process";
import { startBridgeConnection } from "./bridge-connection";

/**
 * The bridge process body — what actually runs once `local-daemon.ts` spawns
 * `RUN_BRIDGE_COMMAND`: this machine plays ACP AGENT over the dial-out
 * transport (`bridge-connection.ts`), reconnecting with backoff for as long as
 * the process lives, so `machines.list`'s `status` reflects whether the bridge
 * is actually connected right now, not just whether it was once redeemed.
 */
export function runBridgeProcess(foreground: boolean): void {
  const home = resolveAcprouterHome();
  // The version is read once. A CLI upgrade on disk must not change a running bridge's version.
  runBackgroundProcess(
    { home, foreground, version: resolveCliVersion() },
    ({ log, reportConnection }) => {
      const config = readDeviceConfig(home);
      if (!config) {
        // `runConnect` (spec §5.4b) always writes device config before starting
        // the bridge, so this only happens if `__run-bridge` were invoked
        // directly outside that flow. Nothing to dial — stay alive and answer
        // signals rather than exiting non-zero.
        log("bridge started (no device config yet) — nothing to connect to, idling");
        return { isConnected: () => false, stop: async () => undefined };
      }
      log(
        `bridge started: server=${config.server} dir=${config.dir} machineId=${config.machineId}`,
      );
      return startBridgeConnection(
        {
          server: config.server,
          machineId: config.machineId,
          dir: config.dir,
          intendedAgentSlug: config.intendedAgentSlug,
          authStatus: config.authStatus,
          bridgeCredential: config.bridgeCredential,
          onConnectionChange: reportConnection,
        },
        log,
      );
    },
  );
}
