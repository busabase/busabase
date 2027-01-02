import type { AgentConnectionVO } from "busabase-contract/domains/agents/types";

const providerNames = new Map([
  ["claude-acp", "Claude Code"],
  ["codex-acp", "Codex"],
  ["buda", "Buda"],
]);

export function getAgentProviderName(
  connection: Pick<AgentConnectionVO, "slug" | "providerAgentSlug" | "computer">,
): string {
  // The same agent can be on two of the person's computers: say which one this is.
  if (connection.computer) return connection.computer.name;
  const slug = connection.providerAgentSlug ?? connection.slug;
  return (
    providerNames.get(slug.startsWith("buda:") ? "buda" : slug) ??
    (slug.startsWith("acprouter:") ? "ACP" : slug)
  );
}
