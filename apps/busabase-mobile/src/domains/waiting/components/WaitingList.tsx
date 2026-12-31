import { fill } from "busabase-core/domains/tasks/utils/task-view";
import {
  UNASSIGNED_REVIEWS,
  type WaitingArea,
} from "busabase-core/domains/waiting/utils/waiting-view";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { NativeEmptyState, NativeErrorState, NativeLoadingState } from "~/components/native-screen";
import { useI18n } from "~/i18n";
import { mobile, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { type useWaiting, useWaitingCopy } from "../hooks/use-waiting";
import { useWaitingOf } from "../hooks/use-waiting-of";
import { NeedCard } from "./NeedCard";

/** Everything that stops without the reader, or one area of it, the urgent things on top. */
export function WaitingList({
  area,
  waiting,
}: {
  /** Null for all of them, each saying where it belongs. */
  area: WaitingArea | null;
  waiting: ReturnType<typeof useWaiting>;
}) {
  const { t } = useI18n();
  const tokens = useTokens();
  const { copy, whyFailed } = useWaitingCopy();
  const { count, isUnknown, items } = useWaitingOf(waiting, area);
  if (waiting.isPending) return <NativeLoadingState label={t.common.loading} />;
  if (!waiting.data) {
    return (
      <NativeErrorState
        message={whyFailed(waiting.error, copy.loadFailed)}
        onRetry={() => void waiting.refetch()}
      />
    );
  }
  const { incomplete, openReviews } = waiting.data;
  const nobodys = area === null || area === "changes" ? openReviews?.count : undefined;
  const retry = waiting.refresh;
  if (count === 0) {
    return isUnknown ? (
      <NativeErrorState message={copy.incomplete} onRetry={retry} />
    ) : (
      <>
        {area ? (
          <NativeEmptyState description={copy.yourTurnEmptyBody} title={copy.yourTurnEmpty} />
        ) : (
          <NativeEmptyState description={copy.emptyBody} title={copy.empty} />
        )}
        <View style={styles.cards}>
          <OpenReviews count={nobodys} />
        </View>
      </>
    );
  }
  return (
    <View style={styles.cards}>
      {items.map((item) => (
        <NeedCard item={item} key={`${item.kind}:${item.id}`} showArea={area === null} />
      ))}
      {count > items.length ? (
        <Text style={[typography.small, { color: tokens.mutedForeground }]}>
          {fill(copy.more, { count: count - items.length })}
        </Text>
      ) : null}
      <OpenReviews count={nobodys} />
      {incomplete ? <Partly onRetry={retry} /> : null}
    </View>
  );
}

/** Changes nobody has: one line, however many, and never part of the number. */
export function OpenReviews({ count }: { count: number | undefined }) {
  const router = useRouter();
  const tokens = useTokens();
  const { copy } = useWaitingCopy();
  if (!count) return null;
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={mobile.hitSlop}
      onPress={() =>
        router.push({ pathname: "/drawer/change-requests", params: { pile: UNASSIGNED_REVIEWS } })
      }
      style={styles.partly}
    >
      <Text style={[typography.small, styles.retry, { color: tokens.mutedForeground }]}>
        {fill(copy.openReviews, { count })}
      </Text>
    </Pressable>
  );
}

/** One of the lists could not be read, so "nothing" or "this is all" would be a guess. */
export function Partly({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  const tokens = useTokens();
  const { copy } = useWaitingCopy();
  return (
    <View style={styles.partly}>
      <Text style={[typography.small, { color: tokens.mutedForeground }]}>{copy.incomplete}</Text>
      <Pressable accessibilityRole="button" hitSlop={mobile.hitSlop} onPress={onRetry}>
        <Text style={[typography.small, styles.retry, { color: tokens.foreground }]}>
          {t.common.retry}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  cards: { gap: spacing[2], marginHorizontal: spacing[5], marginTop: spacing[3] },
  partly: { gap: spacing[1], paddingHorizontal: spacing[1], paddingVertical: spacing[2] },
  retry: { textDecorationLine: "underline" },
});
