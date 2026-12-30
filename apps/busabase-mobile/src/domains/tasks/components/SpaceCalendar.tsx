import type { PersonalTaskVO } from "busabase-contract/domains/personal-tasks/types";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { PersonalRow, PersonalSheet } from "~/domains/personal-tasks/components/PersonalTasks";
import { mobile, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useTaskCopy } from "../hooks/use-task-copy";
import { useTaskPage } from "../hooks/use-tasks";
import { type AnyTask, isPersonalTask, useYours } from "../hooks/use-yours";
import { TaskDays, weekFilters } from "./TaskDays";
import { TaskListRow } from "./TaskListRow";

/** The open tasks by day: the reader's own, also what only they see, or everybody's. */
export function SpaceCalendar({ day, onDay }: { day: string; onDay: (day: string) => void }) {
  const tokens = useTokens();
  const { copy } = useTaskCopy();
  const [isEverybody, setIsEverybody] = useState(false);
  const [touched, setTouched] = useState<PersonalTaskVO | null>(null);
  const { begun, dated, undated } = weekFilters(day);
  const yours = {
    begun: useYours(begun, !isEverybody),
    dated: useYours(dated, !isEverybody),
    undated: useYours(undated, !isEverybody),
  };
  const everybodys = {
    begun: useTaskPage(begun, isEverybody),
    dated: useTaskPage(dated, isEverybody),
    undated: useTaskPage(undated, isEverybody),
  };
  return (
    <>
      <TaskDays<AnyTask>
        answers={isEverybody ? everybodys : yours}
        day={day}
        isYours={(task) => isPersonalTask(task) || task.you.assignee}
        onDay={onDay}
        renderRow={(task, isLast) =>
          isPersonalTask(task) ? (
            <PersonalRow
              isAmongOthers
              key={task.id}
              last={isLast}
              onMore={() => setTouched(task)}
              task={task}
            />
          ) : (
            <TaskListRow key={task.id} last={isLast} task={task} />
          )
        }
      >
        <View accessibilityLabel={copy.calendarWhose} style={styles.whose}>
          {[false, true].map((everybody) => {
            const isChosen = everybody === isEverybody;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: isChosen }}
                hitSlop={mobile.hitSlop}
                key={String(everybody)}
                onPress={() => setIsEverybody(everybody)}
              >
                <Text
                  style={[
                    isChosen ? typography.bodyEm : typography.body,
                    { color: isChosen ? tokens.foreground : tokens.mutedForeground },
                  ]}
                >
                  {everybody ? copy.calendarEverybody : copy.calendarYours}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </TaskDays>
      {touched ? (
        <PersonalSheet key={touched.id} onClosed={() => setTouched(null)} task={touched} />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({ whose: { flexDirection: "row", gap: spacing[3] } });
