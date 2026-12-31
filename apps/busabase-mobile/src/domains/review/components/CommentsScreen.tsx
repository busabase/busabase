import { useOpensOnWaiting } from "busabase-core/domains/waiting/hooks/use-opens-on-waiting";
import { hasDiscussions, numbersOf } from "busabase-core/domains/waiting/utils/waiting-view";
import { discussionMessages } from "busabase-core/i18n/discussions";
import { useLocalSearchParams, useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";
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
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useI18n } from "~/i18n";
import { useDiscussions } from "../hooks/use-discussions";
import { useMentions, useMentionUnreadCount } from "../hooks/use-mentions";
import { mentionDestination, mentionHref } from "../utils/mention-destination";
import { CommentCard } from "./CommentCard";

type Tab = "waiting" | "mentions" | "joined" | "open";

/** What people say to each other, wherever in the space they said it. */
function Comments() {
  const router = useRouter();
  const { t } = useI18n();
  const { copy, locale } = useWaitingCopy();
  const words = discussionMessages[locale];
  const waiting = useWaiting();
  const canWait = !waiting.isUnavailable;
  const canList = canWait && hasDiscussions(waiting.data);
  const opensOnWaiting = useOpensOnWaiting(canWait ? waiting.data : null, "comments");
  // The screen stays mounted, so whoever leads here says which tab it is to show.
  const { tab: asked } = useLocalSearchParams<{ tab?: string }>();
  const labels: Record<Tab, string> = {
    waiting: copy.yourTurn,
    mentions: words.mentions,
    joined: words.joined,
    open: words.open,
  };
  const tabs = (Object.keys(labels) as Tab[]).filter((tab) =>
    tab === "waiting" ? canWait : tab === "mentions" || canList,
  );
  const active: Tab =
    tabs.find((tab) => tab === asked) ?? (canWait && opensOnWaiting ? "waiting" : "mentions");
  const mentions = useMentions({ enabled: active === "mentions" });
  // On every tab: being named has to reach somebody who is not looking for it.
  const unread = useMentionUnreadCount();
  const discussions = useDiscussions(active === "open" ? "open" : "joined", {
    enabled: active === "joined" || active === "open",
  });
  const list = active === "mentions" ? mentions : discussions;

  const opener = (
    item: { href: string | null; subjectId: string; subjectType: string },
    onOpen?: () => void,
  ) => {
    const href = mentionHref(mentionDestination(item.href, item));
    if (!href) return null;
    return () => {
      onOpen?.();
      router.push(href);
    };
  };
  const cards =
    active === "mentions"
      ? mentions.items.map((item, index) => (
          <CommentCard
            at={item.createdAt}
            author={item.author}
            authorId={item.authorId}
            body={item.body}
            isUnread={item.unread}
            key={item.commentId}
            last={index === mentions.items.length - 1}
            onPress={opener(item, () => mentions.markRead(item.commentId))}
            place={item.place ?? null}
          />
        ))
      : discussions.items.map(({ first, last, ...discussion }, index) => (
          <CommentCard
            answer={last}
            at={(last ?? first).createdAt}
            author={first.author}
            authorId={first.authorId}
            body={first.body}
            // In a list of open ones it would say nothing.
            chip={discussion.open ? null : words.ended}
            key={discussion.id}
            last={index === discussions.items.length - 1}
            onPress={opener(discussion)}
            place={discussion.place}
            replies={discussion.replies}
          />
        ));
  const empty: Record<Exclude<Tab, "waiting">, { title: string; description?: string }> = {
    mentions: { title: t.inbox.empty },
    joined: { title: words.joinedEmpty, description: words.joinedEmptyBody },
    open: { title: words.openEmpty, description: words.openEmptyBody },
  };

  return (
    <DrawerScaffold
      onRefresh={active === "waiting" ? waiting.refresh : list.refetch}
      refreshing={active === "waiting" ? waiting.isRefetching : list.refreshing}
      title={t.nav.comments}
    >
      <View style={styles.tabs}>
        <NativeChipList
          onChange={(tab) => router.setParams({ tab })}
          options={tabs.map((tab) => ({
            label: labels[tab],
            meta:
              tab === "waiting"
                ? numbersOf(waiting.data).comments || undefined
                : tab === "mentions"
                  ? unread || undefined
                  : undefined,
            value: tab,
          }))}
          value={active}
        />
      </View>
      {active === "waiting" ? (
        <WaitingList area="comments" waiting={waiting} />
      ) : (
        <>
          {list.loading ? <NativeLoadingState label={t.common.loading} /> : null}
          {list.error && cards.length === 0 ? (
            <NativeErrorState message={words.loadFailed} onRetry={list.refetch} />
          ) : null}
          {!list.loading && !list.error && cards.length === 0 ? (
            <NativeEmptyState {...empty[active]} />
          ) : null}
          {cards.length > 0 ? <NativeSection>{cards}</NativeSection> : null}
          {list.hasMore ? (
            <View style={styles.more}>
              <NativeActionBar>
                <Button
                  disabled={list.loadingMore}
                  label={list.loadingMore ? t.common.loading : t.inbox.loadMore}
                  onPress={list.loadMore}
                  variant="secondary"
                />
              </NativeActionBar>
            </View>
          ) : null}
        </>
      )}
    </DrawerScaffold>
  );
}

export default function CommentsScreen() {
  return (
    <ConnectionGuard>
      <Comments />
    </ConnectionGuard>
  );
}

const styles = StyleSheet.create({
  more: { paddingHorizontal: 16, paddingVertical: 12 },
  tabs: { marginBottom: 2, marginTop: 10 },
});
