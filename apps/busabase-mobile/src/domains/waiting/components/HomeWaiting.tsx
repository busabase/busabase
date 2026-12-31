import { fill } from "busabase-core/domains/tasks/utils/task-view";
import { useRouter } from "expo-router";
import { Check } from "lucide-react-native";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { NativeErrorState } from "~/components/native-screen";
import { TaskListRow } from "~/domains/tasks/components/TaskListRow";
import { useTaskPage } from "~/domains/tasks/hooks/use-tasks";
import { TASK_LIST_HREF } from "~/domains/tasks/utils/task-places";
import { HomeSection } from "~/domains/workspace/components/HomeSection";
import { radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { type useWaiting, useWaitingCopy } from "../hooks/use-waiting";
import { AnswerRow, NeedCard } from "./NeedCard";
import { OpenReviews, Partly } from "./WaitingList";

/** Home is where somebody starts; the Inbox and the task page have the rest. */
const SHOWN = 4;
/** Enough to leave out what stands above already. */
const UNASSIGNED = 20;

function Group({ children }: { children: ReactNode }) {
  const tokens = useTokens();
  return (
    <View style={[styles.group, { backgroundColor: tokens.card, borderColor: tokens.border }]}>
      {children}
    </View>
  );
}

function More({ count }: { count: number }) {
  const tokens = useTokens();
  const { copy } = useWaitingCopy();
  if (count <= 0) return null;
  return (
    <Text style={[typography.small, styles.more, { color: tokens.mutedForeground }]}>
      {fill(copy.more, { count })}
    </Text>
  );
}

function AllClear() {
  const tokens = useTokens();
  const { copy } = useWaitingCopy();
  return (
    <View style={styles.allClear}>
      <Check color={tokens.mutedForeground} size={14} />
      <Text style={[typography.small, { color: tokens.mutedForeground }]}>{copy.allClear}</Text>
    </View>
  );
}

interface Props {
  waiting: ReturnType<typeof useWaiting>;
  /** What Home shows on a server that is older than these lists. */
  otherwise: ReactNode;
  /** The days above. One line says for all of it that something could not be read. */
  days: { isPartly: boolean; refetch: () => unknown };
}

/**
 * What stops without the reader, what they wait for, and what nobody has yet.
 * An empty one is not there: "nothing" is not worth a place on Home.
 */
export function HomeWaiting({ days, otherwise, waiting }: Props) {
  const router = useRouter();
  const { copy, taskCopy, whyFailed } = useWaitingCopy();
  const open = useTaskPage({ pageSize: UNASSIGNED, view: "unassigned" }, waiting.isSuccess);
  if (waiting.isUnavailable) return otherwise;
  if (!waiting.data) {
    return waiting.isError ? (
      <NativeErrorState
        message={whyFailed(waiting.error, copy.loadFailed)}
        onRetry={() => void waiting.refetch()}
      />
    ) : null;
  }

  const { answered, incomplete, needsYou, openReviews, youWaitFor } = waiting.data;
  const answers = [
    ...answered.items.map((item) => ({ hasAnswer: true, item })),
    ...youWaitFor.items.map((item) => ({ hasAnswer: false, item })),
  ].slice(0, SHOWN);
  const above = new Set(needsYou.items.map(({ id }) => id));
  // Their own stand in "you are waiting for".
  const nobody = (open.data?.items ?? [])
    .filter((task) => !task.you.requester && !above.has(task.id))
    .slice(0, SHOWN);
  const toTasks = () => router.push(TASK_LIST_HREF);
  const isPartly = incomplete || (open.isError && !open.data) || days.isPartly;
  return (
    <>
      {needsYou.count > 0 ? (
        <HomeSection
          actionLabel={copy.toInbox}
          onAction={() => router.push("/drawer/inbox")}
          title={`${copy.title} · ${needsYou.count}`}
        >
          <View style={styles.cards}>
            {needsYou.items.slice(0, SHOWN).map((item) => (
              <NeedCard item={item} key={`${item.kind}:${item.id}`} />
            ))}
          </View>
          <More count={needsYou.count - SHOWN} />
        </HomeSection>
      ) : isPartly ? null : (
        <AllClear />
      )}
      {answers.length > 0 ? (
        <HomeSection
          actionLabel={copy.toTasks}
          onAction={toTasks}
          title={`${copy.youWait} · ${answered.count + youWaitFor.count}`}
        >
          <Group>
            {answers.map(({ hasAnswer, item }, index) => (
              <AnswerRow
                hasAnswer={hasAnswer}
                item={item}
                key={`${item.kind}:${item.id}`}
                last={index === answers.length - 1}
              />
            ))}
          </Group>
          <More count={answered.count + youWaitFor.count - answers.length} />
        </HomeSection>
      ) : null}
      {nobody.length > 0 ? (
        <HomeSection actionLabel={copy.toTasks} onAction={toTasks} title={copy.nobody}>
          <Group>
            {nobody.map((task, index) => (
              <TaskListRow
                heading={taskCopy.unassigned}
                key={task.id}
                last={index === nobody.length - 1}
                task={task}
              />
            ))}
          </Group>
        </HomeSection>
      ) : null}
      <OpenReviews count={openReviews?.count} />
      {isPartly ? (
        <Partly
          onRetry={() => void Promise.all([days.refetch(), waiting.refetch(), open.refetch()])}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  allClear: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing[1],
    minHeight: 32,
    paddingHorizontal: spacing[1],
  },
  cards: { gap: spacing[2] },
  group: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  more: { paddingHorizontal: spacing[1] },
});
