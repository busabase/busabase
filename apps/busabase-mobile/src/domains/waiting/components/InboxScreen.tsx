import {
  numbersOf,
  WAITING_AREAS,
  type WaitingArea,
} from "busabase-core/domains/waiting/utils/waiting-view";
import { type Href, useRouter } from "expo-router";
import { ChevronRight } from "lucide-react-native";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { NativeChipList } from "~/components/native-screen";
import { ChangeRequests } from "~/domains/review/components/ChangeRequestsScreen";
import { TASK_LIST_HREF } from "~/domains/tasks/utils/task-places";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useI18n } from "~/i18n";
import { mobile, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useWaiting, useWaitingCopy } from "../hooks/use-waiting";
import { useAreaNames } from "../hooks/use-waiting-of";
import { WaitingList } from "./WaitingList";

/** Everything that waits for the reader, whatever it is; each kind has its own screen too. */
function Inbox() {
  const { t } = useI18n();
  const { copy } = useWaitingCopy();
  const names = useAreaNames();
  const waiting = useWaiting();
  const [chosen, setChosen] = useState<WaitingArea | "all">("all");
  // On a server older than this list, what is in review is the next best thing.
  if (waiting.isUnavailable) return <ChangeRequests title={t.nav.inbox} />;
  const numbers = numbersOf(waiting.data);
  const areas = WAITING_AREAS.filter(
    (area) => area !== "other" || numbers.other || chosen === "other",
  );
  return (
    <DrawerScaffold
      onRefresh={waiting.refresh}
      refreshing={waiting.isRefetching}
      title={t.nav.inbox}
    >
      <View style={styles.tabs}>
        <NativeChipList
          onChange={setChosen}
          options={(["all", ...areas] as const).map((area) => ({
            label: area === "all" ? copy.all : names[area],
            meta: numbers[area] || undefined,
            value: area,
          }))}
          value={chosen}
        />
      </View>
      <WaitingList area={chosen === "all" ? null : chosen} waiting={waiting} />
      {chosen === "all" || chosen === "other" ? null : <AllOf area={chosen} />}
    </DrawerScaffold>
  );
}

/** From what waits for the reader to all there is. Not to "Your turn" there: that is this list. */
function AllOf({ area }: { area: Exclude<WaitingArea, "other"> }) {
  const router = useRouter();
  const tokens = useTokens();
  const { copy } = useWaitingCopy();
  const pages: Record<typeof area, { href: Href; label: string }> = {
    tasks: { href: TASK_LIST_HREF, label: copy.allTasks },
    changes: { href: "/drawer/change-requests?tab=review&pile=", label: copy.allChanges },
    comments: { href: "/drawer/comments?tab=open", label: copy.allComments },
  };
  const { href, label } = pages[area];
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={mobile.hitSlop}
      onPress={() => router.push(href)}
      style={({ pressed }) => [styles.allOf, { opacity: pressed ? 0.6 : 1 }]}
    >
      <Text style={[typography.small, styles.allOfLabel, { color: tokens.foreground }]}>
        {label}
      </Text>
      <ChevronRight color={tokens.mutedForeground} size={14} />
    </Pressable>
  );
}

export default function InboxScreen() {
  return (
    <ConnectionGuard>
      <Inbox />
    </ConnectionGuard>
  );
}

const styles = StyleSheet.create({
  allOf: {
    alignItems: "center",
    alignSelf: "center",
    flexDirection: "row",
    gap: spacing[1],
    marginTop: spacing[3],
    minHeight: 44,
    paddingHorizontal: spacing[3],
  },
  allOfLabel: { fontWeight: "500" },
  tabs: { marginBottom: 2, marginTop: 10 },
});
