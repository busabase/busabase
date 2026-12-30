import type { ChangeRequestVO } from "busabase-contract/types";
import { fill } from "busabase-core/domains/tasks/utils/task-view";
import { UNASSIGNED_REVIEWS } from "busabase-core/domains/waiting/utils/waiting-view";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useState } from "react";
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
import { ChangeRequestCard } from "~/domains/review/components/ChangeRequestCard";
import { MentionCard } from "~/domains/review/components/MentionCard";
import { useInboxChangeRequests } from "~/domains/review/hooks/use-inbox-change-requests";
import { useMentions, useMentionUnreadCount } from "~/domains/review/hooks/use-mentions";
import type { InboxMode } from "~/domains/review/utils/inbox-paging";
import { mentionDestination, mentionHref } from "~/domains/review/utils/mention-destination";
import { WaitingList } from "~/domains/waiting/components/WaitingList";
import { useWaiting, useWaitingCopy } from "~/domains/waiting/hooks/use-waiting";
import { ApprovalsBanner } from "~/domains/workflow/components/ApprovalsBanner";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useI18n } from "~/i18n";
import { mobile, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

/**
 * The first tab is everything that stops without the reader, whatever it is; the
 * others are about one kind of thing each.
 */
type InboxTab = InboxMode | "mentions" | "waiting";

const isRecentChangeRequest = (changeRequest: ChangeRequestVO) => {
  const updatedAt = new Date(changeRequest.updatedAt).getTime();
  if (Number.isNaN(updatedAt)) {
    return false;
  }
  return Date.now() - updatedAt < 24 * 60 * 60 * 1000;
};

function InboxContent() {
  const router = useRouter();
  const { t } = useI18n();
  const tokens = useTokens();
  // Only the changes behind one line of what waits for the reader.
  const { pile } = useLocalSearchParams<{ pile?: string }>();
  const { copy: waitingCopy } = useWaitingCopy();
  const waiting = useWaiting();
  const [chosen, setChosen] = useState<InboxTab>("waiting");
  // On a server older than the first tab, what is in review is the next best thing.
  const activeMode = pile || (chosen === "waiting" && waiting.isUnavailable) ? "review" : chosen;
  const choose = (tab: InboxTab) => {
    setChosen(tab);
    if (pile) router.setParams({ pile: "" });
  };
  const showingWaiting = activeMode === "waiting";
  const showingMentions = activeMode === "mentions";
  const labels: Record<InboxTab, string> = {
    waiting: waitingCopy.title,
    review: t.inbox.review,
    mine: t.inbox.mine,
    done: t.inbox.done,
    mentions: t.inbox.mentions,
  };
  const tabs = (Object.keys(labels) as InboxTab[]).filter(
    (tab) => tab !== "waiting" || !waiting.isUnavailable,
  );
  // Each tab is its own server-side query: the filtering that used to happen
  // here, over a single capped page, could only ever be right for a workspace
  // small enough to fit in it.
  const inbox = useInboxChangeRequests(showingMentions || showingWaiting ? "review" : activeMode, {
    enabled: !showingMentions && !showingWaiting,
    pile: pile || undefined,
  });
  const mentions = useMentions({ enabled: showingMentions });
  // Fetched on every tab, unlike the change-request counts: see the hook — this
  // badge is a notification, not a summary of the tab you are looking at.
  const mentionUnread = useMentionUnreadCount();

  const changeRequests = inbox.changeRequests;
  const active = showingMentions ? mentions : inbox;
  const openMention = (item: (typeof mentions.items)[number]) => {
    // Stamped on open regardless of where it goes — the person has seen it.
    mentions.markRead(item.commentId);
    const href = mentionHref(mentionDestination(item.href, item));
    if (href) router.push(href);
  };

  // Grouping is presentation over the rows already fetched, not filtering:
  // every row here already belongs to this tab.
  const groups = useMemo(() => {
    if (activeMode === "mine") {
      const isOpen = (changeRequest: ChangeRequestVO) =>
        changeRequest.status === "in_review" || changeRequest.status === "approved";
      return [
        { title: t.inbox.open, items: changeRequests.filter(isOpen) },
        { title: t.inbox.closed, items: changeRequests.filter((cr) => !isOpen(cr)) },
      ].filter((group) => group.items.length > 0);
    }
    if (activeMode === "done") {
      return [
        { title: t.inbox.merged, items: changeRequests.filter((cr) => cr.status === "merged") },
        { title: t.inbox.rejected, items: changeRequests.filter((cr) => cr.status === "rejected") },
      ].filter((group) => group.items.length > 0);
    }
    if (activeMode === "review") {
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
  }, [activeMode, changeRequests, t]);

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
      title={t.nav.inbox}
      refreshing={showingWaiting ? waiting.isRefetching : active.refreshing}
      onRefresh={showingWaiting ? () => void waiting.refetch() : active.refetch}
    >
      {/* The first tab has them among the rest already. */}
      {showingWaiting ? null : <ApprovalsBanner />}
      <View style={styles.tabs}>
        <NativeChipList
          value={activeMode}
          options={tabs.map((tab) => ({
            value: tab,
            label: labels[tab],
            // Mentions shows its UNREAD count on every tab: it is a
            // notification and has to reach someone who is not looking for it.
            // The change-request tabs number only what the server counted —
            // absent when it cannot, since a number taken from one page reads
            // as a total and silently understates it.
            meta:
              tab === "waiting"
                ? waiting.data?.needsYou.count || undefined
                : tab === "mentions"
                  ? mentionUnread || undefined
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

      {showingWaiting ? (
        <WaitingList waiting={waiting} />
      ) : (
        <>
          {active.loading ? <NativeLoadingState label={t.common.loading} /> : null}
          {active.error ? (
            <NativeErrorState message={active.error.message} onRetry={active.refetch} />
          ) : null}
          {!active.loading &&
          !active.error &&
          (showingMentions ? mentions.items.length === 0 : changeRequests.length === 0) ? (
            <NativeEmptyState title={t.inbox.empty} />
          ) : null}

          {showingMentions
            ? mentions.items.length > 0 && (
                <NativeSection title={labels.mentions} caption={`${mentions.items.length}`}>
                  {mentions.items.map((item, index) => (
                    <MentionCard
                      key={item.commentId}
                      item={item}
                      last={index === mentions.items.length - 1}
                      onPress={() => openMention(item)}
                    />
                  ))}
                </NativeSection>
              )
            : showGroups
              ? (groups ?? []).map(renderGroup)
              : changeRequests.length > 0 && (
                  <NativeSection title={labels[activeMode]} caption={`${changeRequests.length}`}>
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
          {active.hasMore ? (
            <View style={styles.loadMoreWrap}>
              <NativeActionBar>
                <Button
                  label={active.loadingMore ? t.common.loading : t.inbox.loadMore}
                  variant="secondary"
                  disabled={active.loadingMore}
                  onPress={active.loadMore}
                />
              </NativeActionBar>
            </View>
          ) : null}
        </>
      )}
    </DrawerScaffold>
  );
}

export default function InboxScreen() {
  return (
    <ConnectionGuard>
      <InboxContent />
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
