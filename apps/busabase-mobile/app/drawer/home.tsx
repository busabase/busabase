import {
  HOME_ACTIVITY_PREVIEW_COUNT,
  HOME_PENDING_PREVIEW_COUNT,
  HOME_RECENT_PREVIEW_COUNT,
  isHomeDigestEmpty,
} from "busabase-core/dashboard/home";
import { useStandBack } from "busabase-core/domains/tasks/hooks/use-stand-back";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { NativeErrorState, NativeLoadingState } from "~/components/native-screen";
import { ActivityEventRow } from "~/domains/review/components/ActivityEventRow";
import { ChangeRequestCard } from "~/domains/review/components/ChangeRequestCard";
import { useActivityFeed } from "~/domains/review/hooks/use-activity-feed";
import { usePendingChangeRequests } from "~/domains/review/hooks/use-pending-change-requests";
import { HomeWeek } from "~/domains/tasks/components/HomeWeek";
import { useNextDays } from "~/domains/tasks/hooks/use-next-days";
import { HomeWaiting } from "~/domains/waiting/components/HomeWaiting";
import { useWaiting } from "~/domains/waiting/hooks/use-waiting";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { CreateNodeModal } from "~/domains/workspace/components/CreateNodeModal";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { EmptyWorkspaceGuide } from "~/domains/workspace/components/EmptyWorkspaceGuide";
import { HomeSection } from "~/domains/workspace/components/HomeSection";
import { NodeAvatar } from "~/domains/workspace/components/NodeAvatar";
import { useKnownNodeCache } from "~/domains/workspace/hooks/use-known-node-cache";
import type { KnownNode } from "~/domains/workspace/utils/known-node-cache";
import { getMobileNodeDestination } from "~/domains/workspace/utils/node-navigation";
import { fmt, useI18n } from "~/i18n";
import { radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

/** Dashed hint line used where a section has nothing yet — never a blank gap. */
function HomeHint({ children }: { children: string }) {
  const tokens = useTokens();

  return (
    <View style={[styles.hint, { borderColor: tokens.border }]}>
      <Text style={[typography.small, { color: tokens.mutedForeground }]}>{children}</Text>
    </View>
  );
}

/**
 * The landing digest. Answers "where do I pick up?" with three stacked signals —
 * what needs you, what you were last in, what the workspace has been doing —
 * instead of dropping every visitor straight into Inbox, whose empty state
 * reads as "nothing here for you" to anyone without a pending review.
 *
 * Mirrors the web dashboard's HomeView
 * (packages/busabase-core/src/domains/dashboard/components/home.tsx); the
 * section rules (what counts as pending, how many rows each preview shows) come
 * from the shared `busabase-core/dashboard/home` helpers so the two can't drift.
 */
function HomeContent() {
  const router = useRouter();
  const tokens = useTokens();
  const { t } = useI18n();
  const nodeCache = useKnownNodeCache();

  const waiting = useWaiting();
  const nextDays = useNextDays();
  const standsBack = useStandBack(nextDays.isReading);
  // On a server that cannot say yet what waits for this person, what is in
  // review is the next best thing.
  const pendingQuery = usePendingChangeRequests({ enabled: waiting.isUnavailable });
  const activityQuery = useActivityFeed(HOME_ACTIVITY_PREVIEW_COUNT);

  const pending = pendingQuery.preview;

  // The same store the search screen reads — visiting a node anywhere in the app
  // already records it, so this feed needs no tracking of its own.
  const [recent, setRecent] = useState<KnownNode[]>([]);
  // Own instance rather than the drawer's — the guide's CTA has to work without
  // making the user open the drawer first, which is the whole point of it.
  const [createOpen, setCreateOpen] = useState(false);
  useEffect(() => {
    if (!nodeCache) {
      setRecent([]);
      return;
    }
    let cancelled = false;
    const read = () => {
      void nodeCache.listVisited().then((nodes) => {
        if (!cancelled) setRecent(nodes.slice(0, HOME_RECENT_PREVIEW_COUNT));
      });
    };
    read();
    const unsubscribe = nodeCache.subscribe(read);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [nodeCache]);

  const activityEvents = (activityQuery.data ?? []).slice(0, HOME_ACTIVITY_PREVIEW_COUNT);
  const recentRows = useMemo(() => {
    const rows: KnownNode[][] = [];
    for (let index = 0; index < recent.length; index += 2) {
      rows.push(recent.slice(index, index + 2));
    }
    return rows;
  }, [recent]);

  // A brand-new workspace gets the onboarding guide rather than three empty shells.
  const isEverythingEmpty = isHomeDigestEmpty({
    activityCount: activityEvents.length,
    isActivityLoaded: !activityQuery.isPending,
    isWaitingLoaded: waiting.isUnavailable ? pendingQuery.isLoaded : !waiting.isPending,
    pendingCount: waiting.data?.needsYou.count ?? pendingQuery.count,
    recentCount: recent.length,
  });

  const openNode = (node: KnownNode) => {
    const destination = getMobileNodeDestination(node);
    if (destination.status === "unsupported") return;
    void nodeCache?.markVisited(node.id);
    router.push({ pathname: destination.pathname, params: destination.params } as never);
  };

  const refetchAll = () => {
    if (waiting.isUnavailable) pendingQuery.refetch();
    else void waiting.refetch();
    void nextDays.refetch();
    void activityQuery.refetch();
  };

  return (
    <DrawerScaffold
      title={t.home.title}
      contentWidth="readable"
      refreshing={waiting.isRefetching || pendingQuery.refreshing || activityQuery.isRefetching}
      onRefresh={refetchAll}
    >
      {pendingQuery.error ? (
        <NativeErrorState message={pendingQuery.error.message} onRetry={pendingQuery.refetch} />
      ) : null}

      {isEverythingEmpty ? (
        <EmptyWorkspaceGuide onCreate={() => setCreateOpen(true)} />
      ) : (
        <View style={styles.homeDigest}>
          <HomeWeek days={nextDays.days} tasks={nextDays.tasks} />

          {/* Each part only when something is genuinely waiting: an empty
              "Waiting for you" card is exactly the cold greeting this landing
              screen exists to avoid, so then it is one quiet line. Not before the
              days above it, which would push it from under the reader's finger. */}
          {standsBack ? null : (
            <HomeWaiting
              days={nextDays}
              otherwise={
                pending.length > 0 ? (
                  <HomeSection
                    title={t.home.pendingTitle}
                    actionLabel={fmt(t.home.pendingCount, { count: pendingQuery.count })}
                    actionAccessibilityLabel={t.home.pendingViewAll}
                    onAction={() => router.push("/drawer/change-requests")}
                  >
                    <View
                      style={[
                        styles.listGroup,
                        { backgroundColor: tokens.card, borderColor: tokens.border },
                      ]}
                    >
                      {pending
                        .slice(0, HOME_PENDING_PREVIEW_COUNT)
                        .map((changeRequest, index, items) => (
                          <ChangeRequestCard
                            key={changeRequest.id}
                            changeRequest={changeRequest}
                            last={index === items.length - 1}
                            onPress={() =>
                              router.push({
                                pathname: "/change-requests/[id]",
                                params: { id: changeRequest.id },
                              })
                            }
                          />
                        ))}
                    </View>
                  </HomeSection>
                ) : null
              }
              waiting={waiting}
            />
          )}

          <HomeSection title={t.home.recentTitle}>
            {recent.length > 0 ? (
              <View style={styles.recentGrid}>
                {recentRows.map((row) => (
                  <View key={row[0]?.id} style={styles.recentRow}>
                    {row.map((node) => {
                      return (
                        <Pressable
                          key={node.id}
                          accessibilityRole="button"
                          accessibilityLabel={node.name}
                          style={({ pressed }) => [
                            styles.recentCard,
                            { backgroundColor: tokens.card, borderColor: tokens.border },
                            { opacity: pressed ? 0.68 : 1 },
                          ]}
                          onPress={() => openNode(node)}
                        >
                          <NodeAvatar node={node} size={17} color={tokens.mutedForeground} />
                          <Text
                            numberOfLines={1}
                            style={[
                              typography.small,
                              styles.recentTitle,
                              { color: tokens.foreground },
                            ]}
                          >
                            {node.name}
                          </Text>
                        </Pressable>
                      );
                    })}
                    {row.length === 1 ? <View style={styles.recentSpacer} /> : null}
                  </View>
                ))}
              </View>
            ) : (
              <HomeHint>{t.home.recentEmptyBody}</HomeHint>
            )}
          </HomeSection>

          <HomeSection
            title={t.home.activityTitle}
            actionLabel={t.home.activityViewAll}
            onAction={() => router.push("/drawer/activity")}
          >
            {activityQuery.isPending ? (
              <NativeLoadingState label={t.common.loading} />
            ) : activityEvents.length > 0 ? (
              <View
                style={[
                  styles.listGroup,
                  { backgroundColor: tokens.card, borderColor: tokens.border },
                ]}
              >
                {activityEvents.map((event, index) => (
                  <ActivityEventRow
                    key={event.id}
                    event={event}
                    last={index === activityEvents.length - 1}
                  />
                ))}
              </View>
            ) : (
              <HomeHint>{t.home.activityEmptyBody}</HomeHint>
            )}
          </HomeSection>
        </View>
      )}
      <CreateNodeModal
        visible={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(changeRequestId) => {
          setCreateOpen(false);
          // Node creation is a change request; open it for review (the node
          // appears after merge). Same hand-off the drawer's create flow uses.
          router.push({ pathname: "/change-requests/[id]", params: { id: changeRequestId } });
        }}
      />
    </DrawerScaffold>
  );
}

export default function HomeScreen() {
  return (
    <ConnectionGuard>
      <HomeContent />
    </ConnectionGuard>
  );
}

const styles = StyleSheet.create({
  homeDigest: {
    marginHorizontal: spacing[5],
    paddingTop: spacing[4],
    gap: spacing[6],
  },
  listGroup: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    overflow: "hidden",
  },
  recentGrid: { gap: spacing[2] },
  recentRow: { flexDirection: "row", gap: spacing[2] },
  recentCard: {
    minWidth: 0,
    minHeight: 48,
    flex: 1,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: spacing[3],
    flexDirection: "row",
    alignItems: "center",
    gap: spacing[2],
  },
  recentSpacer: { flex: 1 },
  recentTitle: { flex: 1, minWidth: 0, fontWeight: "500" },
  hint: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    borderStyle: "dashed",
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[3],
  },
});
