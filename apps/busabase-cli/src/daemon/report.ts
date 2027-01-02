import { findAgentsInUse } from "@acprouter/cli/bridge-connection";
import {
  getHostedAgent,
  HOSTED_AGENTS_CAPABILITY,
  hostedAgentCliCapability,
} from "@acprouter/contract/types/hosted-agents";
import { resolvePinnedDistribution } from "@acprouter/core/registry-sync";
import type { ComputerReport } from "busabase-contract/domains/agents/computer-service";

/** What this computer tells its servers: its system, this version, and the agents found on it. */
export const describeComputer = (cliVersion: string): ComputerReport => ({
  platform: process.platform,
  cliVersion,
  capabilities: [HOSTED_AGENTS_CAPABILITY, ...findAgentsInUse().map(hostedAgentCliCapability)],
});

export const agentNames = (slugs: readonly string[]): string[] =>
  slugs.map((slug) => getHostedAgent(slug)?.name ?? slug);

/** The ones worth naming to the person. `uvx` alone says nothing about using a Python agent. */
export const agentsHere = (): string[] =>
  findAgentsInUse().filter((slug) => !resolvePinnedDistribution(slug)?.uvx);
