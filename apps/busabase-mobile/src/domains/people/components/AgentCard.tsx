import { skipToken, useQuery } from "@tanstack/react-query";
import { getAgentConnectionAvailability } from "busabase-core/domains/agents/utils/agent-connection-state";
import { fill } from "busabase-core/domains/tasks/utils/task-view";
import { agentAvailabilityCopy } from "busabase-core/i18n/agent-availability";
import { useRouter } from "expo-router";
import { Bot } from "lucide-react-native";
import { StyleSheet, View } from "react-native";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { useAgentConnections } from "~/domains/agents/hooks/use-agent-connections";
import { useStartAgentSession } from "~/domains/agents/hooks/use-start-agent-session";
import { radius } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { usePeopleCopy } from "../hooks/use-people-copy";
import { IdentityCard } from "./IdentityCard";

export interface AgentRef {
  name: string;
  slug: string;
}

/** Which agent it is, whether it can be used, and who connected it. */
export function AgentCard({
  agent: { name, slug },
  onClose,
}: {
  agent: AgentRef;
  onClose: () => void;
}) {
  const buda = useBusabaseOrpc();
  const router = useRouter();
  const tokens = useTokens();
  const { copy, locale, nameOf } = usePeopleCopy();
  const start = useStartAgentSession(slug);
  const connections = useAgentConnections();
  const { canChat, state, transport } = getAgentConnectionAvailability({
    connections: connections.data,
    error: connections.isError,
    pending: connections.isPending,
    slug,
  });
  // The phone only offers what its owner connected, as in its list of agents.
  const isOwn = connections.data?.find((one) => one.slug === slug)?.ownedByCurrentUser === true;
  const { data: detail } = useQuery({
    ...(buda && transport === "remote-websocket" && state === "saved"
      ? buda.orpc.agents.connections.detail.queryOptions({ input: { slug } })
      : { queryKey: ["no-connection", "agent-connection"], queryFn: skipToken }),
    retry: false,
  });
  return (
    <IdentityCard
      actions={[
        canChat &&
          isOwn && {
            label: copy.chat,
            loading: start.isPending,
            onPress: () => start.mutate(undefined, { onSuccess: onClose }),
          },
        {
          label: copy.details,
          onPress: () => {
            onClose();
            router.push({ pathname: "/agents/[slug]", params: { slug } });
          },
        },
      ]}
      face={
        <View style={[styles.face, { backgroundColor: tokens.ai.fill }]}>
          <Bot color={tokens.ai.text} size={24} />
        </View>
      }
      lines={[
        agentAvailabilityCopy(locale)[state],
        detail?.connectedBy && fill(copy.connectedBy, { name: nameOf(detail.connectedBy) }),
      ]}
      name={name}
      problem={start.error?.message}
    />
  );
}

const styles = StyleSheet.create({
  face: {
    alignItems: "center",
    borderRadius: radius.xl,
    height: 48,
    justifyContent: "center",
    width: 48,
  },
});
