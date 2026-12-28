import type { TaskVO } from "busabase-contract/domains/tasks/types";
import { describeDue, isTaskClosed } from "busabase-core/domains/tasks/utils/task-view";
import { useRouter } from "expo-router";
import { ChevronRight } from "lucide-react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useTaskCopy } from "../hooks/use-task-copy";
import { TaskLock, TaskStateChip, useTaskMeta } from "./TaskParts";

interface TaskListRowProps {
  task: TaskVO;
  /** What the section it stands in is called. */
  heading?: string;
  hidePlace?: boolean;
  last?: boolean;
}

/** One task in a list. The one thing to press is on its own screen. */
export function TaskListRow({ heading, hidePlace, last, task }: TaskListRowProps) {
  const tokens = useTokens();
  const router = useRouter();
  const { copy, locale } = useTaskCopy();
  const describeMeta = useTaskMeta();
  const due = isTaskClosed(task) ? null : describeDue(task, copy, locale, new Date());
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push({ pathname: "/tasks/[id]", params: { id: task.id } })}
      style={({ pressed }) => [
        styles.row,
        { opacity: pressed ? 0.72 : 1 },
        !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: tokens.border },
      ]}
    >
      <View style={styles.text}>
        <View style={styles.line}>
          <Text
            numberOfLines={2}
            style={[typography.bodyEm, styles.title, { color: tokens.foreground }]}
          >
            {task.title}
          </Text>
          {task.visibility === "involved" ? <TaskLock /> : null}
        </View>
        {/* The day comes first, so a long name cannot push it out. */}
        <Text numberOfLines={1} style={[typography.small, { color: tokens.mutedForeground }]}>
          {due ? (
            <Text style={task.overdue ? { color: tokens.rejected.text } : undefined}>{due}</Text>
          ) : null}
          {`${due ? " · " : ""}${describeMeta(task, hidePlace)}`}
        </Text>
        <TaskStateChip heading={heading} task={task} />
      </View>
      <ChevronRight color={tokens.mutedForeground} size={18} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing[2],
    paddingHorizontal: 14,
    paddingVertical: spacing[3],
  },
  text: { flex: 1, gap: spacing[1], minWidth: 0 },
  line: { alignItems: "center", flexDirection: "row", gap: spacing[2] },
  title: { flexShrink: 1 },
});
