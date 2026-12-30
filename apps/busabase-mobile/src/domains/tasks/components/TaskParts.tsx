import type { TaskVO } from "busabase-contract/domains/tasks/types";
import {
  describeTaskPeople,
  describeTaskState,
  type TaskState,
  type TaskTone,
} from "busabase-core/domains/tasks/utils/task-view";
import { Lock } from "lucide-react-native";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { isMissingRouteError } from "~/api/mobile-api-compat";
import { NativeEmptyState } from "~/components/native-screen";
import { useI18n } from "~/i18n";
import { radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useTaskCopy } from "../hooks/use-task-copy";

export function TaskStateChip({ heading, task }: { heading?: string; task: TaskVO }) {
  const { copy, nameOf } = useTaskCopy();
  const state = describeTaskState(task, copy, nameOf);
  // The heading above it says the same already.
  return state.label === heading ? null : <StateChip state={state} />;
}

export function StateChip({ state: { label, tone } }: { state: TaskState }) {
  const tokens = useTokens();
  const tones: Record<TaskTone, { text: string; fill: string }> = {
    attention: { text: tokens.review.text, fill: `${tokens.review.base}2B` },
    active: tokens.ai,
    done: { text: tokens.merged.text, fill: `${tokens.merged.base}2B` },
    quiet: { text: tokens.mutedForeground, fill: tokens.muted },
  };
  const { fill, text } = tones[tone];
  return (
    <View style={[styles.chip, { backgroundColor: fill }]}>
      <Text numberOfLines={1} style={[typography.small, styles.chipText, { color: text }]}>
        {label}
      </Text>
    </View>
  );
}

export function TaskLock() {
  const tokens = useTokens();
  const { copy } = useTaskCopy();
  return (
    <View accessibilityLabel={copy.locked} accessibilityRole="image" accessible>
      <Lock color={tokens.mutedForeground} size={14} />
    </View>
  );
}

/** "Lin asked you · New Year poster" */
export function useTaskMeta() {
  const { copy, nameOf } = useTaskCopy();
  return (task: TaskVO, hidePlace = false) =>
    [describeTaskPeople(task, copy, nameOf), hidePlace ? null : task.place?.name]
      .filter(Boolean)
      .join(" · ");
}

export function TaskNote({ children, intro }: { children: ReactNode; intro?: string }) {
  const tokens = useTokens();
  return (
    <View style={[styles.note, { backgroundColor: tokens.muted }]}>
      {intro ? (
        <Text style={[typography.small, { color: tokens.mutedForeground }]}>{intro}</Text>
      ) : null}
      <Text style={[typography.body, { color: tokens.foreground }]}>{children}</Text>
    </View>
  );
}

/** Why there is nothing to show, and what to do about it. */
export function TaskLoadProblem({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useI18n();
  const { copy, whyFailed } = useTaskCopy();
  if (isMissingRouteError(error)) {
    return <NativeEmptyState description={t.tasks.needUpdateHint} title={t.tasks.needUpdate} />;
  }
  if ((error as { code?: string } | null)?.code === "NOT_FOUND") {
    return <NativeEmptyState description={copy.notFoundBody} title={copy.notFound} />;
  }
  return (
    <NativeEmptyState
      actionLabel={t.common.retry}
      onAction={onRetry}
      title={whyFailed(error, copy.loadFailed)}
    />
  );
}

const styles = StyleSheet.create({
  chip: {
    alignSelf: "flex-start",
    borderRadius: radius.full,
    flexShrink: 1,
    paddingHorizontal: spacing[2],
    paddingVertical: 2,
  },
  chipText: { fontWeight: "500" },
  note: {
    borderRadius: radius.md,
    gap: 2,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
  },
});
