import { type ChannelFilesCapability, ChannelFilesCapabilitySchema } from "@acprouter/contract";
import type { ClientConnection } from "@agentclientprotocol/sdk";

export const DASHBOARD_FILE_HEADER = "Trusted ACP Router file instructions for this turn:";

interface SessionChannelFiles {
  connection: ClientConnection;
  capability: ChannelFilesCapability;
}
type ChannelFilesGlobal = typeof globalThis & {
  __acprouterSessionChannelFiles?: Map<string, SessionChannelFiles>;
};
const registry = () => {
  const global = globalThis as ChannelFilesGlobal;
  global.__acprouterSessionChannelFiles ??= new Map();
  return global.__acprouterSessionChannelFiles;
};

/** Only a validated live bridged session response supplies this capability. */
export function rememberSessionChannelFiles(
  sessionId: string,
  connection: ClientConnection,
  raw: unknown,
) {
  const parsed = ChannelFilesCapabilitySchema.safeParse(raw);
  if (parsed.success) registry().set(sessionId, { connection, capability: parsed.data });
  else registry().delete(sessionId);
}

export function getSessionChannelFiles(sessionId: string, connection?: ClientConnection) {
  const entry = registry().get(sessionId);
  if (!entry || entry.connection.signal.aborted || (connection && connection !== entry.connection))
    return undefined;
  return entry.capability;
}

export function forgetSessionChannelFiles(sessionId: string) {
  registry().delete(sessionId);
}
