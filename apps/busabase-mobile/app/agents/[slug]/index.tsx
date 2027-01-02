import { skipToken, useInfiniteQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo } from "react";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import {
  NativeActionBar,
  NativeEmptyState,
  NativeErrorState,
  NativeLoadingState,
  NativeRow,
  NativeSection,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { useAgentName } from "~/domains/agents/hooks/use-agent-connections";
import { useStartAgentSession } from "~/domains/agents/hooks/use-start-agent-session";
import { agentSessionStatusLabel } from "~/domains/agents/utils/session-status";
import { BackButton } from "~/domains/workspace/components/BackButton";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { fmt, useI18n } from "~/i18n";
import { formatDate } from "~/lib/format";

const SESSION_PAGE_SIZE = 20;

function AgentSessionsContent() {
  const params = useLocalSearchParams<{ slug?: string }>();
  const slug = typeof params.slug === "string" ? params.slug : "";
  const router = useRouter();
  const { locale, t } = useI18n();
  const buda = useBusabaseOrpc();

  const sessionsOptions = useMemo(
    () =>
      buda
        ? buda.orpc.agents.sessions.listPaged.infiniteOptions({
            input: (cursor: string | undefined) => ({ slug, limit: SESSION_PAGE_SIZE, cursor }),
            initialPageParam: undefined as string | undefined,
            getNextPageParam: (last: { nextCursor: string | null }) => last.nextCursor ?? undefined,
          })
        : null,
    [buda, slug],
  );
  const sessionsQuery = useInfiniteQuery(
    sessionsOptions ?? {
      queryKey: ["no-connection", "agent-sessions", slug],
      queryFn: skipToken,
      initialPageParam: undefined as string | undefined,
      getNextPageParam: () => undefined,
    },
  );
  const sessions = sessionsQuery.data?.pages.flatMap((page) => page.items) ?? [];

  const start = useStartAgentSession(slug);

  const agentName = useAgentName(slug);

  return (
    <DrawerScaffold
      title={agentName}
      headerLeading={<BackButton otherwise="/drawer/agents" />}
      refreshing={sessionsQuery.isRefetching}
      onRefresh={() => void sessionsQuery.refetch()}
      footer={
        <NativeActionBar>
          <Button
            label={t.agents.newSession}
            fullWidth
            disabled={start.isPending}
            onPress={() => start.mutate()}
          />
        </NativeActionBar>
      }
    >
      {sessionsQuery.isLoading ? <NativeLoadingState label={t.agents.title} /> : null}
      {sessionsQuery.isError ? (
        <NativeErrorState
          message={t.agents.loadSessionsFailedTitle}
          onRetry={() => void sessionsQuery.refetch()}
        />
      ) : null}
      {!sessionsQuery.isLoading && !sessionsQuery.isError && sessions.length === 0 ? (
        <NativeEmptyState
          title={t.agents.noSessionsTitle}
          description={fmt(t.agents.noSessionsBody, { name: agentName })}
        />
      ) : null}
      {sessions.length > 0 ? (
        <NativeSection>
          {sessions.map((session, index) => (
            <NativeRow
              key={session.id}
              title={formatDate(session.createdAt, locale)}
              subtitle={fmt(t.agents.sessionItemLabel, {
                time: formatDate(session.lastActivityAt, locale),
                status: agentSessionStatusLabel(session.status, t.agents),
              })}
              last={index === sessions.length - 1}
              onPress={() =>
                router.push({
                  pathname: "/agents/[slug]/[sessionId]",
                  params: { slug, sessionId: session.id },
                })
              }
            />
          ))}
          {sessionsQuery.hasNextPage ? (
            <NativeRow title="Load more" last onPress={() => void sessionsQuery.fetchNextPage()} />
          ) : null}
        </NativeSection>
      ) : null}
    </DrawerScaffold>
  );
}

export default function AgentSessionsScreen() {
  return (
    <ConnectionGuard>
      <AgentSessionsContent />
    </ConnectionGuard>
  );
}
