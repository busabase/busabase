import type { UseQueryResult } from "@tanstack/react-query";
import { isOn, rangeOf, weekOf } from "busabase-core/domains/tasks/utils/calendar-layout";
import { addDays, type TaskDays as Days } from "busabase-core/domains/tasks/utils/task-days";
import { fill, localDay } from "busabase-core/domains/tasks/utils/task-view";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { NativeLoadingState, NativeRow, NativeSection } from "~/components/native-screen";
import { Partly } from "~/domains/waiting/components/WaitingList";
import { useI18n } from "~/i18n";
import { spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useTaskCopy } from "../hooks/use-task-copy";
import { TaskFold } from "./TaskFold";
import { TaskLoadProblem } from "./TaskParts";
import { TaskWeek, type WeekEntry } from "./TaskWeek";

/** The most the server gives at once. A week or a list of late ones rarely has more. */
const pageSize = 100;

interface OneTask extends Days {
  id: string;
  overdue: boolean;
}

/** What to read for the week a day is in. Open tasks only, as nothing else is asked for. */
export const weekFilters = (day: string) => {
  const week = weekOf(day);
  return {
    dated: { from: week[0], pageSize, to: week[6] },
    undated: { pageSize, undated: true },
    // Begun by yesterday, and some of it is still going on.
    begun: { pageSize, to: addDays(localDay(new Date()), -1) },
  };
};

type Answer<T> = Pick<
  UseQueryResult<{ items: T[]; total: number }>,
  "data" | "error" | "isPending" | "refetch"
> & {
  /** Something that belongs to it could not be read. */
  isPartly?: boolean;
};

interface TaskDaysProps<T> {
  day: string;
  onDay: (day: string) => void;
  answers: Record<keyof ReturnType<typeof weekFilters>, Answer<T>>;
  isYours?: (task: T) => boolean;
  renderRow: (task: T, isLast: boolean) => ReactNode;
  /** Beside the name of the month. */
  children?: ReactNode;
}

/** The week, the tasks of the day they tapped, and below it what has no day. */
export function TaskDays<T extends OneTask>({
  answers: { begun, dated, undated },
  children,
  day,
  isYours = () => true,
  onDay,
  renderRow,
}: TaskDaysProps<T>) {
  const tokens = useTokens();
  const { t } = useI18n();
  const { copy, locale } = useTaskCopy();
  // An older server does not know these questions and answers with everything.
  const inWeek = (dated.data?.items ?? []).flatMap((task) => {
    const range = rangeOf(task);
    return range ? [{ range, task }] : [];
  });
  const thatDay = inWeek.filter(({ range }) => isOn(day, range)).map(({ task }) => task);
  const noDay = (undated.data?.items ?? []).filter(({ dueDate }) => !dueDate);
  const late = (begun.data?.items ?? []).filter(({ overdue }) => overdue);
  const failed = [dated, undated].find(({ error }) => error);
  const partly = [dated, undated, begun].filter(
    (list) => list.isPartly || (list === begun && list.error),
  );
  const isCut = [dated, undated].some(({ data }) => data && data.total > data.items.length);
  const rows = (tasks: readonly T[]) =>
    tasks.map((task, index) => renderRow(task, index === tasks.length - 1));
  const heading = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
    weekday: "long",
  }).format(new Date(`${day}T00:00:00Z`));

  return (
    <>
      {late.length > 0 ? (
        <TaskFold count={late.length} title={copy.pastTheirDay}>
          {rows(late)}
        </TaskFold>
      ) : null}
      <TaskWeek
        day={day}
        entries={inWeek.map(
          ({ range, task }): WeekEntry => ({
            id: task.id,
            range,
            tone: task.overdue ? "overdue" : isYours(task) ? "yours" : "others",
          }),
        )}
        onDay={onDay}
      >
        {children}
      </TaskWeek>
      {failed ? (
        <TaskLoadProblem error={failed.error} onRetry={() => void failed.refetch()} />
      ) : dated.isPending ? (
        <NativeLoadingState label={t.common.loading} />
      ) : (
        <NativeSection
          caption={thatDay.length > 0 ? `${thatDay.length}` : undefined}
          title={heading}
        >
          {thatDay.length > 0 ? rows(thatDay) : <NativeRow last title={t.tasks.nothingThatDay} />}
        </NativeSection>
      )}
      {noDay.length > 0 ? (
        <TaskFold count={noDay.length} title={copy.undatedTitle}>
          {rows(noDay)}
        </TaskFold>
      ) : null}
      {partly.length > 0 && !failed ? (
        <View style={styles.partly}>
          <Partly
            onRetry={() => {
              for (const list of partly) void list.refetch();
            }}
          />
        </View>
      ) : null}
      {isCut ? (
        <Text style={[typography.small, styles.cut, { color: tokens.mutedForeground }]}>
          {fill(copy.calendarCut, { count: pageSize })}
        </Text>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  cut: { marginHorizontal: spacing[5], marginTop: spacing[3] },
  partly: { marginHorizontal: spacing[5] },
});
