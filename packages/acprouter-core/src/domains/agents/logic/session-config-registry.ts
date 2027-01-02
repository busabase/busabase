import type * as acp from "@agentclientprotocol/sdk";

type SessionConfiguration = Pick<acp.LoadSessionResponse, "configOptions" | "modes">;
type ConfigurationState = {
  configuration: SessionConfiguration;
  revisions: { config: number; mode: number };
  listeners: Set<(update: acp.SessionUpdate) => void>;
};
type GlobalWithConfiguration = typeof globalThis & {
  __acprouterSessionConfiguration?: Map<string, ConfigurationState>;
};

function registry(): Map<string, ConfigurationState> {
  const state = globalThis as GlobalWithConfiguration;
  state.__acprouterSessionConfiguration ??= new Map();
  return state.__acprouterSessionConfiguration;
}

export function rememberSessionConfiguration(
  sessionId: string,
  response: SessionConfiguration,
): void {
  const previous = registry().get(sessionId);
  registry().set(sessionId, {
    configuration: structuredClone({
      configOptions: response.configOptions,
      modes: response.modes,
    }),
    listeners: previous?.listeners ?? new Set(),
    revisions: previous?.revisions ?? { config: 0, mode: 0 },
  });
}

export function getSessionConfiguration(sessionId: string): SessionConfiguration | undefined {
  return registry().get(sessionId)?.configuration;
}

export function getSessionConfigurationRevisions(sessionId: string): {
  config: number;
  mode: number;
} {
  const revisions = registry().get(sessionId)?.revisions;
  return { config: revisions?.config ?? 0, mode: revisions?.mode ?? 0 };
}

/** Only confirmed runtime updates change the cached descriptors. */
export function observeSessionConfigurationUpdate(
  sessionId: string,
  update: acp.SessionUpdate,
): void {
  const state = registry().get(sessionId);
  if (!state) return;
  if (update.sessionUpdate === "config_option_update") {
    state.revisions.config += 1;
    state.configuration.configOptions = structuredClone(update.configOptions);
  } else if (update.sessionUpdate === "current_mode_update" && state.configuration.modes) {
    state.revisions.mode += 1;
    state.configuration.modes.currentModeId = update.currentModeId;
  }
  for (const listener of state.listeners) listener(update);
}

/** Preserve every update emitted during a setter without replacing the prompt watcher. */
export function collectSessionConfigurationUpdates(sessionId: string): {
  updates: acp.SessionUpdate[];
  stop: () => void;
} {
  const state = registry().get(sessionId);
  const updates: acp.SessionUpdate[] = [];
  const listener = (update: acp.SessionUpdate) => updates.push(update);
  state?.listeners.add(listener);
  return { updates, stop: () => state?.listeners.delete(listener) };
}

export function forgetSessionConfiguration(sessionId: string): void {
  registry().delete(sessionId);
}
