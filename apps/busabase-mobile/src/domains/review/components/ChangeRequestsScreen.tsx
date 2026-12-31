import type { ChangeRequestVO } from "busabase-contract/types";
import { fill } from "busabase-core/domains/tasks/utils/task-view";
import { useOpensOnWaiting } from "busabase-core/domains/waiting/hooks/use-opens-on-waiting";
import { numbersOf, UNASSIGNED_REVIEWS } from "busabase-core/domains/waiting/utils/waiting-view";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  NativeActionBar,
  NativeChipList,
  NativeEmptyState,
  NativeErrorState,
  NativeLoadingState,
  NativeSection,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { WaitingList } from "~/domains/waiting/components/WaitingList";
import { useWaiting, useWaitingCopy } from "~/domains/waiting/hooks/use-waiting";
import { ApprovalsBanner } from "~/domains/workflow/components/ApprovalsBanner";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useI18n } from "~/i18n";
import { mobile, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useInboxChangeRequests } from "../hooks/use-inbox-change-requests";
import type { InboxMode } from "../utils/inbox-paging";
import { ChangeRequestCard } from "./ChangeRequestCard";

/** The first tab is the reader's part of the Inbox; the others are what the server is asked for. */
type Tab = InboxMode | "waiting";

const isRecentChangeRequest = (changeRequest: ChangeRequestVO) => {
  const updatedAt = new Date(changeRequest.updatedAt).getTime();
  if (Number.isNaN(updatedAt)) {
    return false;
  }
  return Date.now() - updatedAt < 24 * 60 * 60 * 1000;
};

/** Every proposed change, whoever it waits for, and what became of it. */
export function ChangeRequests({ title }: { title: string }) {
  const router = useRouter();
  const { t } = useI18n();
  const tokens = useTokens();
  // `pile`: only the changes behind one line of what waits for the reader. The
  // screen stays mounted, so whoever leads here says which tab it is to show.
  const { pile, tab: asked } = useLocalSearchParams<{ pile?: string; tab?: string }>();
  const { copy: waitingCopy } = useWaitingCopy();
  const waiting = useWaiting();
  const canWait = !waiting.isUnavailable;
  const opensOnWaiting = useOpensOnWaiting(canWait ? waiting.data : null, "changes");
  const labels: Record<Tab, string> = {
    waiting: waitingCopy.yourTurn,
    review: t.inbox.review,
    mine: t.inbox.mine,
    done: t.inbox.done,
  };
  const tabs = (Object.keys(labels) as Tab[]).filter((tab) => tab !== "waiting" || canWait);
  const active: Tab = pile
    ? "review"
    : (tabs.find((tab) => tab === asked) ?? (opensOnWaiting ? "waiting" : "review"));
  const choose = (tab: Tab) => router.setParams({ pile: "", tab });
  const isWaiting = active === "waiting";
  // Each tab is its own server-side query: the filtering that used to happen
  // here, over a single capped page, could only ever be right for a workspace
  // small enough to fit in it.
  const inbox = useInboxChangeRequests(isWaiting ? "review" : active, {
    enabled: !isWaiting,
    pile: pile || undefined,
  });

  const changeRequests = inbox.changeRequests;

  // Grouping is presentation over the rows already fetched, not filtering:
  // every row here already belongs to this tab.
  const groups = useMemo(() => {
    if (active === "mine") {
      const isOpen = (changeRequest: ChangeRequestVO) =>
        changeRequest.status === "in_review" || changeRequest.status === "approved";
      return [
        { title: t.inbox.open, items: changeRequests.filter(isOpen) },
        { title: t.inbox.closed, items: changeRequests.filter((cr) => !isOpen(cr)) },
      ].filter((group) => group.items.length > 0);
    }
    if (active === "done") {
      return [
        { title: t.inbox.merged, items: changeRequests.filter((cr) => cr.status === "merged") },
        { title: t.inbox.rejected, items: changeRequests.filter((cr) => cr.status === "rejected") },
      ].filter((group) => group.items.length > 0);
    }
    if (active === "review") {
      const needsReview = changeRequests.filter((cr) => cr.status === "in_review");
      return [
        {
          title: t.inbox.readyToMerge,
          items: changeRequests.filter((cr) => cr.status === "approved"),
        },
        { title: t.inbox.new, items: needsReview.filter(isRecentChangeRequest) },
        { title: t.inbox.earlier, items: needsReview.filter((cr) => !isRecentChangeRequest(cr)) },
      ].filter((group) => group.items.length > 0);
    }
    return null;
  }, [active, changeRequests, t]);

  const showGroups = (groups ?? []).some((group) => group.items.length > 0);

  const openChangeRequest = (changeRequest: ChangeRequestVO) =>
    router.push({
      pathname: "/change-requests/[id]",
      params: { id: changeRequest.id },
    });

  const renderGroup = (group: { title: string; items: ChangeRequestVO[] }) => {
    if (group.items.length === 0) {
      return null;
    }
    return (
      <NativeSection key={group.title} title={group.title} caption={`${group.items.length}`}>
        {group.items.map((changeRequest, index) => (
          <ChangeRequestCard
            key={changeRequest.id}
            changeRequest={changeRequest}
            last={index === group.items.length - 1}
            onPress={() => openChangeRequest(changeRequest)}
          />
        ))}
      </NativeSection>
    );
  };

  return (
    <DrawerScaffold
      title={title}
      refreshing={isWaiting ? waiting.isRefetching : inbox.refreshing}
      onRefresh={isWaiting ? waiting.refresh : inbox.refetch}
    >
      {/* The Inbox has them, on a server that knows what waits. */}
      {canWait ? null : <ApprovalsBanner />}
      <View style={styles.tabs}>
        <NativeChipList
          value={active}
          options={tabs.map((tab) => ({
            value: tab,
            label: labels[tab],
            // Only what the server counted — absent when it cannot, since a number
            // taken from one page reads as a total and silently understates it.
            meta:
              tab === "waiting"
                ? numbersOf(waiting.data).changes || undefined
                : inbox.counts?.[tab],
          }))}
          onChange={choose}
        />
      </View>

      {pile ? (
        <View style={styles.pile}>
          {inbox.total ? (
            <Text style={[typography.small, { color: tokens.mutedForeground }]}>
              {fill(
                pile === UNASSIGNED_REVIEWS ? waitingCopy.openReviews : waitingCopy.changesCount,
                { count: inbox.total },
              )}
            </Text>
          ) : null}
          <Pressable
            accessibilityRole="button"
            hitSlop={mobile.hitSlop}
            onPress={() => choose("review")}
          >
            <Text style={[typography.small, styles.viewAll, { color: tokens.foreground }]}>
              {waitingCopy.viewAll}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {isWaiting ? (
        <WaitingList area="changes" waiting={waiting} />
      ) : (
        <>
          {inbox.loading ? <NativeLoadingState label={t.common.loading} /> : null}
          {inbox.error ? (
            <NativeErrorState message={inbox.error.message} onRetry={inbox.refetch} />
          ) : null}
          {!inbox.loading && !inbox.error && changeRequests.length === 0 ? (
            <NativeEmptyState title={t.inbox.empty} />
          ) : null}
          {showGroups
            ? (groups ?? []).map(renderGroup)
            : changeRequests.length > 0 && (
                <NativeSection title={labels[active]} caption={`${changeRequests.length}`}>
                  {changeRequests.map((changeRequest, index) => (
                    <ChangeRequestCard
                      key={changeRequest.id}
                      changeRequest={changeRequest}
                      last={index === changeRequests.length - 1}
                      onPress={() => openChangeRequest(changeRequest)}
                    />
                  ))}
                </NativeSection>
              )}
          {inbox.hasMore ? (
            <View style={styles.loadMoreWrap}>
              <NativeActionBar>
                <Button
                  label={inbox.loadingMore ? t.common.loading : t.inbox.loadMore}
                  variant="secondary"
                  disabled={inbox.loadingMore}
                  onPress={inbox.loadMore}
                />
              </NativeActionBar>
            </View>
          ) : null}
        </>
      )}
    </DrawerScaffold>
  );
}

export default function ChangeRequestsScreen() {
  const { t } = useI18n();
  return (
    <ConnectionGuard>
      <ChangeRequests title={t.nav.changeRequests} />
    </ConnectionGuard>
  );
}

const styles = StyleSheet.create({
  tabs: { marginTop: 10, marginBottom: 2 },
  pile: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 8,
  },
  viewAll: { textDecorationLine: "underline" },
  loadMoreWrap: { paddingHorizontal: 16, paddingVertical: 12 },
});
