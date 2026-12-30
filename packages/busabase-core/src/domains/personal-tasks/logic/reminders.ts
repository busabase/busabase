import "server-only";

/**
 * What a host's scheduler has to remind people of, from what they wrote down for
 * themselves. It only reads; the host sends each one once by its `key`.
 */

import { and, between, eq, gte, isNotNull, isNull } from "drizzle-orm";
import type { Db } from "../../tasks/logic/access";
import { dayIn, isMorning } from "../../tasks/logic/due";
import { busabaseTasks } from "../../tasks/schema/tasks";
import { busabasePersonalTasks, type PersonalTaskPO } from "../schema/personal-tasks";

const DAY_MS = 24 * 60 * 60_000;

export interface PersonalReminder {
  /** Stays the same however often it is collected. */
  key: string;
  userId: string;
  /** Their day is here, or the task they follow has ended. */
  why: "day" | "ended";
  tasks: Pick<PersonalTaskPO, "id" | "title" | "note" | "dueDate" | "link">[];
}

/** One message per person and morning, however many they wrote down. */
const collectDays = async (db: Db, at: Date): Promise<PersonalReminder[]> => {
  const rows = await db
    .select()
    .from(busabasePersonalTasks)
    .where(
      and(
        isNull(busabasePersonalTasks.doneAt),
        // Wide enough for every time zone; the exact day is compared below.
        between(
          busabasePersonalTasks.dueDate,
          dayIn(null, new Date(at.getTime() - DAY_MS)),
          dayIn(null, new Date(at.getTime() + DAY_MS)),
        ),
      ),
    )
    .orderBy(busabasePersonalTasks.createdAt, busabasePersonalTasks.id);
  const byPerson = new Map<string, PersonalReminder>();
  for (const task of rows) {
    if (task.dueDate !== dayIn(task.timeZone, at) || !isMorning(task.timeZone, at)) continue;
    // Written down today for today: they have just said so.
    if (dayIn(task.timeZone, task.createdAt) === task.dueDate) continue;
    const key = ["personal", "day", task.userId, task.dueDate, task.timeZone].join(":");
    const reminder = byPerson.get(key);
    if (reminder) reminder.tasks.push(task);
    else byPerson.set(key, { key, userId: task.userId, why: "day", tasks: [task] });
  }
  return [...byPerson.values()];
};

const collectEnded = async (db: Db, at: Date): Promise<PersonalReminder[]> => {
  const rows = await db
    .select({ task: busabasePersonalTasks, closedAt: busabaseTasks.closedAt })
    .from(busabasePersonalTasks)
    .innerJoin(busabaseTasks, eq(busabaseTasks.id, busabasePersonalTasks.followsTaskId))
    .where(
      and(
        isNull(busabasePersonalTasks.doneAt),
        isNotNull(busabasePersonalTasks.followsTaskId),
        gte(busabaseTasks.closedAt, new Date(at.getTime() - 2 * DAY_MS)),
      ),
    );
  return rows.map(({ closedAt, task }) => ({
    // Reopened and finished again, it ends a second time.
    key: `personal:ended:${task.id}:${closedAt?.getTime()}`,
    userId: task.userId,
    why: "ended" as const,
    tasks: [task],
  }));
};

export const collectPersonalReminders = async (db: Db, at: Date): Promise<PersonalReminder[]> => {
  const [days, ended] = await Promise.all([collectDays(db, at), collectEnded(db, at)]);
  return [...days, ...ended];
};
