import type { WaitingItemVO } from "busabase-contract/domains/waiting/types";
import { describeDay, fill } from "busabase-core/domains/tasks/utils/task-view";
import {
  areaOf,
  describeAnswer,
  describeNeed,
  describeWhenDue,
  waitingSince,
} from "busabase-core/domains/waiting/utils/waiting-view";
import { useRouter } from "expo-router";
import { ChevronRight } from "lucide-react-native";
import type { ReactNode } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { NativeInlineError } from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { StateChip } from "~/domains/tasks/components/TaskParts";
import { radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useWaitingAct, useWaitingCopy } from "../hooks/use-waiting";
import { useAreaNames } from "../hooks/use-waiting-of";
import { waitingDestination } from "../utils/waiting-destination";

interface Props {
  item: WaitingItemVO;
}

/** Null when there is no page for it, here or on the web. */
function useOpen(item: WaitingItemVO): (() => void) | null {
  const router = useRouter();
  const destination = waitingDestination(item);
  if (!destination) return null;
  return () => {
    if ("url" in destination) void Linking.openURL(destination.url);
    else router.push(destination.href);
  };
}

/** Its day, or since when it waits. */
function When({ item, orSince = false }: Props & { orSince?: boolean }) {
  const tokens = useTokens();
  const { locale, taskCopy } = useWaitingCopy();
  const due = describeWhenDue(item, taskCopy, locale);
  const since = orSince ? waitingSince(item) : null;
  const text = due?.text ?? (since ? describeDay(since, locale, new Date()) : null);
  if (!text) return null;
  return (
    <Text
      style={[
        typography.small,
        { color: due?.overdue ? tokens.rejected.text : tokens.mutedForeground },
      ]}
    >
      {text}
    </Text>
  );
}

function Press({ children, onPress }: { children: ReactNode; onPress: (() => void) | null }) {
  if (!onPress) return <View style={styles.press}>{children}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.press, { opacity: pressed ? 0.72 : 1 }]}
    >
      {children}
    </Pressable>
  );
}

/** One thing that needs the reader: who, what, and the one thing to press. */
export function NeedCard({
  item,
  showArea = false,
}: Props & {
  /** Among things of other kinds: where it belongs. */
  showArea?: boolean;
}) {
  const tokens = useTokens();
  const names = useAreaNames();
  const area = areaOf(item.kind);
  const { copy, nameOf, taskCopy, whyFailed } = useWaitingCopy();
  const open = useOpen(item);
  const router = useRouter();
  const act = useWaitingAct(item, (byOther) =>
    router.push({
      pathname: "/tasks/[id]",
      params: { id: item.id, ...(byOther ? { missed: "1" } : {}) },
    }),
  );
  const view = describeNeed(item, copy, taskCopy);
  // Where one press is all of it, it is pressed here; the words still lead there.
  const here = view.act === "take" || view.act === "finish" ? view.act : null;
  const gap = /^\w/.test(view.did) ? " " : "";
  const who = [
    showArea && area !== "other" ? names[area] : null,
    view.named ? fill(`{name}${gap}${view.did}`, { name: nameOf(item.from) }) : view.did,
    item.from && item.via ? fill(copy.via, { agent: item.via }) : null,
    item.place === view.headline ? null : item.place,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <View style={[styles.card, { backgroundColor: tokens.card, borderColor: tokens.border }]}>
      <Press onPress={open}>
        <Text numberOfLines={2} style={[typography.small, { color: tokens.mutedForeground }]}>
          {who}
        </Text>
        <Text numberOfLines={2} style={[typography.bodyEm, { color: tokens.foreground }]}>
          {view.headline}
        </Text>
        {view.detail ? (
          <Text numberOfLines={2} style={[typography.small, { color: tokens.mutedForeground }]}>
            {view.detail}
          </Text>
        ) : null}
      </Press>
      {act.error ? <NativeInlineError message={whyFailed(act.error, copy.failed)} /> : null}
      <View style={styles.line}>
        <View style={[styles.line, styles.standing]}>
          {view.state ? <StateChip state={view.state} /> : null}
          <When item={item} orSince />
        </View>
        {view.act === "reply" && item.comment ? (
          <Button
            accessibilityHint={copy.gotItHint}
            disabled={act.isPending}
            label={copy.gotIt}
            onPress={() => act.mutate("got-it")}
            style={styles.button}
            variant="secondary"
          />
        ) : null}
        {here ? (
          <Button
            disabled={act.isPending}
            label={view.button}
            onPress={() => act.mutate(here)}
            style={styles.button}
          />
        ) : open ? (
          <Button label={view.button} onPress={open} style={styles.button} />
        ) : null}
      </View>
    </View>
  );
}

/** One thing the reader waits for, or has an answer to. */
export function AnswerRow({
  hasAnswer,
  item,
  last,
}: Props & { hasAnswer: boolean; last: boolean }) {
  const tokens = useTokens();
  const { copy, nameOf, taskCopy } = useWaitingCopy();
  const open = useOpen(item);
  const { detail, headline, state } = describeAnswer(
    item,
    nameOf(item.from),
    copy,
    taskCopy,
    hasAnswer,
  );
  return (
    <View
      style={[
        styles.answer,
        !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: tokens.border },
      ]}
    >
      <Press onPress={open}>
        <Text numberOfLines={2} style={[typography.bodyEm, { color: tokens.foreground }]}>
          {headline}
        </Text>
        {detail ? (
          <Text numberOfLines={2} style={[typography.small, { color: tokens.mutedForeground }]}>
            {detail}
          </Text>
        ) : null}
        <View style={styles.line}>
          <StateChip state={state} />
          <When item={item} />
        </View>
      </Press>
      {open ? <ChevronRight color={tokens.mutedForeground} size={18} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  answer: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing[2],
    paddingHorizontal: 14,
    paddingVertical: spacing[3],
  },
  button: { minHeight: 40 },
  card: {
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    gap: spacing[2],
    paddingHorizontal: 14,
    paddingVertical: spacing[3],
  },
  line: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: spacing[2] },
  standing: { flex: 1, minWidth: 96 },
  press: { flex: 1, gap: spacing[1], minWidth: 0 },
});
