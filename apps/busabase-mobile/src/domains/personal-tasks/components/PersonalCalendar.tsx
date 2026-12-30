import type { PersonalTaskVO } from "busabase-contract/domains/personal-tasks/types";
import { localDay } from "busabase-core/domains/tasks/utils/task-view";
import { useState } from "react";
import { TaskDays, weekFilters } from "~/domains/tasks/components/TaskDays";
import { usePersonalTaskPage } from "../hooks/use-personal-tasks";
import { PersonalRow, PersonalSheet, QuickAdd } from "./PersonalTasks";

/** What the reader wrote down for themselves, by day. */
export function PersonalCalendar() {
  const today = localDay(new Date());
  const [day, setDay] = useState(today);
  const [touched, setTouched] = useState<PersonalTaskVO | null>(null);
  const filters = weekFilters(day);
  const answers = {
    begun: usePersonalTaskPage(filters.begun),
    dated: usePersonalTaskPage(filters.dated),
    undated: usePersonalTaskPage(filters.undated),
  };
  return (
    <>
      <QuickAdd day={day < today ? undefined : day} />
      <TaskDays
        answers={answers}
        day={day}
        onDay={setDay}
        renderRow={(task, isLast) => (
          <PersonalRow key={task.id} last={isLast} onMore={() => setTouched(task)} task={task} />
        )}
      />
      {touched ? (
        <PersonalSheet key={touched.id} onClosed={() => setTouched(null)} task={touched} />
      ) : null}
    </>
  );
}
