import { agendaOf } from "busabase-core/domains/tasks/utils/calendar-layout";
import { useRouter } from "expo-router";
import { AlarmClock } from "lucide-react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { HomeSection } from "~/domains/workspace/components/HomeSection";
import { radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import type { useNextDays } from "../hooks/use-next-days";
import { useTaskCopy } from "../hooks/use-task-copy";
import { isPersonalTask } from "../hooks/use-yours";
import { CALENDAR_HREF, PERSONAL_TASKS_HREF } from "../utils/task-places";

/** The next seven days, today first. Not there while none of them has anything. */
export function HomeWeek({ days, tasks }: Pick<ReturnType<typeof useNextDays>, "days" | "tasks">) {
  const tokens = useTokens();
  const router = useRouter();
  const { copy, locale } = useTaskCopy();
  const agenda = agendaOf(days, tasks);
  if (agenda.length === 0) return null;
  const name = new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short" });
  return (
    <HomeSection
      actionLabel={copy.openCalendar}
      onAction={() => router.push(CALENDAR_HREF)}
      title={copy.nextDays}
    >
      <View style={[styles.days, { backgroundColor: tokens.card, borderColor: tokens.border }]}>
        {agenda.map(({ day, here }, index) => (
          <View
            key={day}
            style={[
              styles.day,
              index > 0 && {
                borderColor: tokens.border,
                borderTopWidth: StyleSheet.hairlineWidth,
              },
            ]}
          >
            <Text
              style={[
                typography.small,
                styles.name,
                day === days[0] && styles.today,
                { color: day === days[0] ? tokens.foreground : tokens.mutedForeground },
              ]}
            >
              {`${name.format(new Date(`${day}T00:00:00Z`))} ${Number(day.slice(8))}`}
            </Text>
            <View style={styles.tasks}>
              {here.map(({ task }) => {
                const isPersonal = isPersonalTask(task);
                return (
                  <Pressable
                    accessibilityLabel={
                      isPersonal ? `${task.title}, ${copy.calendarPersonal}` : task.title
                    }
                    accessibilityRole="button"
                    key={task.id}
                    onPress={() =>
                      isPersonal
                        ? router.push(PERSONAL_TASKS_HREF)
                        : router.push({ pathname: "/tasks/[id]", params: { id: task.id } })
                    }
                    style={({ pressed }) => [styles.task, { opacity: pressed ? 0.72 : 1 }]}
                  >
                    {isPersonal ? <AlarmClock color={tokens.mutedForeground} size={14} /> : null}
                    <Text
                      numberOfLines={1}
                      style={[typography.body, styles.title, { color: tokens.foreground }]}
                    >
                      {task.title}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ))}
      </View>
    </HomeSection>
  );
}

const styles = StyleSheet.create({
  day: {
    flexDirection: "row",
    gap: spacing[3],
    paddingHorizontal: 14,
    paddingVertical: spacing[1],
  },
  days: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  name: { paddingTop: 11, width: 56 },
  task: { alignItems: "center", flexDirection: "row", gap: spacing[2], minHeight: 40 },
  tasks: { flex: 1, minWidth: 0 },
  title: { flexShrink: 1 },
  today: { fontWeight: "600" },
});
