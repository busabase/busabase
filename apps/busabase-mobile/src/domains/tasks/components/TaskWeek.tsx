import {
  type DayRange,
  isOn,
  layOutWeek,
  weekOf,
} from "busabase-core/domains/tasks/utils/calendar-layout";
import { addDays } from "busabase-core/domains/tasks/utils/task-days";
import { localDay } from "busabase-core/domains/tasks/utils/task-view";
import { ChevronLeft, ChevronRight } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "~/i18n";
import { mobile, radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useTaskCopy } from "../hooks/use-task-copy";

export interface WeekEntry {
  id: string;
  range: DayRange;
  tone: "yours" | "others" | "overdue";
}

/** Lines under the days. What does not fit is in the list of its day all the same. */
const MOST_LANES = 4;
const LANE = 6;
const GAP = 4;

interface TaskWeekProps {
  day: string;
  onDay: (day: string) => void;
  entries: readonly WeekEntry[];
  /** Beside the name of the month. */
  children?: ReactNode;
}

/** One week in a row. Something that takes several days is one line under all of them. */
export function TaskWeek({ children, day, entries, onDay }: TaskWeekProps) {
  const tokens = useTokens();
  const { t } = useI18n();
  const { locale } = useTaskCopy();
  const today = localDay(new Date());
  const week = weekOf(day);
  const bars = layOutWeek(week, entries).filter(({ lane }) => lane < MOST_LANES);
  const name = (of: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(
      new Date(`${of}T00:00:00Z`),
    );
  const colors = {
    yours: tokens.primary,
    others: tokens.mutedForeground,
    overdue: tokens.rejected.base,
  };
  const turn = (label: string, by: number, icon: ReactNode) => (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      hitSlop={mobile.hitSlop}
      onPress={() => onDay(addDays(day, by * 7))}
      style={[styles.turn, { borderColor: tokens.border }]}
    >
      {icon}
    </Pressable>
  );
  const icon = { color: tokens.foreground, size: 18 };

  return (
    <View style={styles.container}>
      <View style={styles.head}>
        {turn(t.tasks.weekBefore, -1, <ChevronLeft {...icon} />)}
        {turn(t.tasks.weekAfter, 1, <ChevronRight {...icon} />)}
        <Text style={[typography.bodyEm, { color: tokens.foreground }]}>
          {name(day, { month: "long", year: "numeric" })}
        </Text>
        {day === today ? null : (
          <Pressable
            accessibilityRole="button"
            hitSlop={mobile.hitSlop}
            onPress={() => onDay(today)}
          >
            <Text style={[typography.small, { color: tokens.mutedForeground }]}>
              {t.tasks.today}
            </Text>
          </Pressable>
        )}
        <View style={styles.whose}>{children}</View>
      </View>
      <View>
        <View style={styles.week}>
          {week.map((one) => {
            const count = entries.filter(({ range }) => isOn(one, range)).length;
            const isChosen = one === day;
            return (
              <Pressable
                accessibilityLabel={`${name(one, { day: "numeric", month: "long", weekday: "long" })}, ${count}`}
                accessibilityRole="button"
                accessibilityState={{ selected: isChosen }}
                key={one}
                onPress={() => onDay(one)}
                style={styles.day}
              >
                <Text style={[typography.caption, { color: tokens.mutedForeground }]}>
                  {name(one, { weekday: "narrow" })}
                </Text>
                <View
                  style={[
                    styles.number,
                    one === today && { borderColor: tokens.border, borderWidth: 1 },
                    isChosen && { backgroundColor: tokens.primary },
                  ]}
                >
                  <Text
                    style={[
                      typography.bodyEm,
                      { color: isChosen ? tokens.primaryForeground : tokens.foreground },
                    ]}
                  >
                    {Number(one.slice(8))}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
        <View pointerEvents="none" style={styles.bars}>
          {bars.map(({ column, endsHere, entry, lane, span, startsHere }) => (
            <View
              key={entry.id}
              style={[
                styles.bar,
                {
                  left: `${(column / 7) * 100}%`,
                  // Where it goes on in the week before or after, it reaches the edge.
                  paddingLeft: startsHere ? GAP : 0,
                  paddingRight: endsHere ? GAP : 0,
                  top: lane * LANE,
                  width: `${(span / 7) * 100}%`,
                },
              ]}
              testID={`task-bar-${entry.id}`}
            >
              <View style={[styles.line, { backgroundColor: colors[entry.tone] }]} />
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { position: "absolute" },
  bars: { height: MOST_LANES * LANE, marginTop: spacing[1] },
  container: { gap: spacing[3], marginHorizontal: spacing[5], marginTop: spacing[3] },
  day: { alignItems: "center", flex: 1, gap: spacing[1], minHeight: 56 },
  head: { alignItems: "center", flexDirection: "row", gap: spacing[2] },
  line: { height: 4 },
  number: {
    alignItems: "center",
    borderRadius: radius.full,
    height: 34,
    justifyContent: "center",
    width: 34,
  },
  turn: {
    alignItems: "center",
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    height: 32,
    justifyContent: "center",
    width: 32,
  },
  week: { flexDirection: "row" },
  whose: { flex: 1, flexDirection: "row", justifyContent: "flex-end" },
});
