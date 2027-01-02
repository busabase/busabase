import { useQueryClient } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { useCallback } from "react";

/** Reloads every list an agent, or the computer it is on, shows up in. */
export function useRefreshAgents(orpc: BusabaseQueryUtils) {
  const queryClient = useQueryClient();
  return useCallback(
    () =>
      Promise.all(
        [
          orpc.agents.computers.list.queryKey(),
          orpc.agents.catalog.queryKey(),
          orpc.agents.sessions.list.queryKey(),
          orpc.agents.connections.list.queryKey({ input: { scope: "mine" } }),
          orpc.agents.connections.list.queryKey({ input: { scope: "space" } }),
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      ),
    [orpc, queryClient],
  );
}
