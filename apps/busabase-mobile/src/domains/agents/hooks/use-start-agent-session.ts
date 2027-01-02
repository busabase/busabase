import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";

/** Starts a conversation with an agent and opens it. */
export function useStartAgentSession(slug: string) {
  const buda = useBusabaseOrpc();
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: async () => {
      if (!buda) throw new Error("Not connected");
      return buda.client.agents.sessions.create({ slug });
    },
    onSuccess: (session) => {
      // The sessions of this agent, and how many the list of agents says it has.
      if (buda) void queryClient.invalidateQueries({ queryKey: buda.orpc.agents.key() });
      router.push({
        pathname: "/agents/[slug]/[sessionId]",
        params: { slug, sessionId: session.id },
      });
    },
  });
}
