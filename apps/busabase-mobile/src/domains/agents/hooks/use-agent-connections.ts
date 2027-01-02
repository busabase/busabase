import { skipToken, useQuery } from "@tanstack/react-query";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { useI18n } from "~/i18n";

/** Every agent of the space, whoever connected it. */
export function useAgentConnections() {
  const buda = useBusabaseOrpc();
  return useQuery(
    buda
      ? buda.orpc.agents.connections.list.queryOptions({ input: { scope: "space" } })
      : { queryKey: ["no-connection", "agent-connections"], queryFn: skipToken },
  );
}

/** The name of an agent, for a page that only knows its slug. */
export function useAgentName(slug: string): string {
  const { t } = useI18n();
  const { data, isPending } = useAgentConnections();
  return data?.find((one) => one.slug === slug)?.agentName ?? (isPending ? t.agents.title : slug);
}
