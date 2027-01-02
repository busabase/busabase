import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { busabaseDir, writePrivateFile } from "../config-file.js";

/**
 * What `busabase-cli daemon` keeps on this computer, under `~/.busabase/daemon`.
 * `computers.json` holds each server's credential for this computer (owner-only);
 * the background process writes `state.json`, and the commands read it.
 */

/** One Busabase this computer is connected to. */
export interface ServerConnection {
  server: string;
  computerId: string;
  /** This computer's own. It outlives the sign-in that connected it. */
  credential: string;
  name: string;
  /** Where its owner sees it. */
  url: string;
}

export interface DaemonConfig {
  /** Made up once, so connecting again is the same computer. */
  deviceId: string;
  /** Where agents work when a conversation names no folder. */
  folder: string;
  /** Where the person's shell finds programs. A service starts without it. */
  searchPath: string[];
  servers: ServerConnection[];
}

export type ServerStatus = "connecting" | "connected" | "paused" | "disconnected";

export interface ServerState {
  status: ServerStatus;
  /** ISO time `status` last changed. */
  since: string;
  /** Why it is not connected, when known. */
  detail?: string;
}

export const daemonHome = (): string => join(busabaseDir(), "daemon");
export const runtimeRoot = (): string => join(busabaseDir(), "runtime");
export const configPath = (): string => join(daemonHome(), "computers.json");
const statePath = (): string => join(daemonHome(), "state.json");

/** A folder of its own, in plain sight: agents start here, never in the person's projects. */
export const defaultFolder = (): string => join(homedir(), `${"busabase"}-agents`);

const readJson = <T>(path: string): Partial<T> | null => {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return value && typeof value === "object" ? (value as Partial<T>) : null;
  } catch {
    return null;
  }
};

/** Replaced in one step: the other side reads at any moment, and half a file would read as empty. */
const writeJson = (path: string, value: unknown): void => {
  const next = `${path}.${process.pid}.tmp`;
  writePrivateFile(next, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(next, path);
};

export function readDaemonConfig(): DaemonConfig {
  const saved = readJson<DaemonConfig>(configPath());
  return {
    deviceId: saved?.deviceId ?? randomUUID(),
    folder: saved?.folder ?? defaultFolder(),
    searchPath: saved?.searchPath ?? [],
    servers: saved?.servers ?? [],
  };
}

export const writeDaemonConfig = (config: DaemonConfig): void => writeJson(configPath(), config);

export const updateDaemonConfig = (
  change: (config: DaemonConfig) => Partial<DaemonConfig>,
): DaemonConfig => {
  const current = readDaemonConfig();
  const next = { ...current, ...change(current) };
  writeDaemonConfig(next);
  return next;
};

export const readServerStates = (): Record<string, ServerState> =>
  (readJson<Record<string, ServerState>>(statePath()) as Record<string, ServerState> | null) ?? {};

export const writeServerStates = (states: Record<string, ServerState>): void =>
  writeJson(statePath(), states);

/** The shell's folders worth remembering. `npx` puts its own temporary ones first. */
export const currentSearchPath = (path = process.env.PATH ?? ""): string[] =>
  path
    .split(delimiter)
    .filter((dir) => isAbsolute(dir) && !/[\\/]node_modules[\\/]\.bin[\\/]?$/.test(dir));

/**
 * `current` first, then what was remembered from other shells and is still there: an assistant's
 * shell often has fewer folders than the person's own, and must not make agents disappear.
 */
export const mergeSearchPath = (
  current: readonly string[],
  remembered: readonly string[],
): string[] => [...new Set([...current, ...remembered.filter((dir) => existsSync(dir))])];

export function ensureFolder(folder: string): void {
  mkdirSync(folder, { recursive: true });
}
