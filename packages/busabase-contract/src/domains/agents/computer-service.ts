import { z } from "zod";

/**
 * What a computer's background service (`busabase-cli daemon`) and the Busabase
 * it is connected to say to each other. Not part of the public API: both ends
 * are ours, but a service can be older than the server, so fields are only added.
 */

export const COMPUTER_SERVICE_PATHS = {
  register: "/api/local-agents/register",
  checkIn: "/api/local-agents/check-in",
  disconnect: "/api/local-agents/disconnect",
  /** WebSocket. */
  bridge: "/api/local-agents/bridge",
} as const;

/** How often a connected computer reports. */
export const COMPUTER_CHECK_IN_INTERVAL_MS = 5 * 60_000;

/** What a computer says about itself, on connecting and at every report. */
export const ComputerReportSchema = z.object({
  /** `process.platform`. */
  platform: z.string().max(32),
  cliVersion: z.string().max(64),
  /** What it can run, in `@acprouter/contract`'s words. */
  capabilities: z.array(z.string().max(128)).max(200),
});
export type ComputerReport = z.infer<typeof ComputerReportSchema>;

/** Sent with the person's own sign-in. */
export const RegisterComputerInputSchema = ComputerReportSchema.extend({
  /** Made up once on that computer, so connecting again is the same computer. */
  deviceId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  name: z.string().trim().min(1).max(100),
  /** The person signed in for this alone: end that sign-in once the computer has its credential. */
  endSignIn: z.boolean().optional(),
});
export type RegisterComputerInput = z.infer<typeof RegisterComputerInputSchema>;

export const RegisteredComputerSchema = z.object({
  computerId: z.string().min(1),
  /** Proves it is this computer from now on, instead of the person's sign-in. */
  credential: z.string().min(1),
  name: z.string(),
  /** Names of the agents its owner can use now. */
  agents: z.string().array(),
  /** Where the person sees their computers. */
  url: z.string(),
});
export type RegisteredComputer = z.infer<typeof RegisteredComputerSchema>;

/** `active: false`: keep reporting, but its agents cannot be used right now. */
export const ComputerCheckInSchema = z.object({ active: z.boolean(), name: z.string() });
export type ComputerCheckIn = z.infer<typeof ComputerCheckInSchema>;

/**
 * What one conversation's agent may use, in `_meta.hostAccess` of the request
 * that starts or reopens it. The computer turns it into the agent's Busabase
 * tools for the server it is signed in to, never for an address sent to it.
 */
export const ComputerSessionAccessSchema = z.object({
  version: z.literal(1),
  spaceId: z.string().min(1),
  apiKey: z.string().min(1),
  /** What the agent knows this connection by; the server answers for the tools of this one only. */
  connection: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  agent: z.object({ slug: z.string().min(1), name: z.string().min(1) }),
});
export type ComputerSessionAccess = z.infer<typeof ComputerSessionAccessSchema>;
