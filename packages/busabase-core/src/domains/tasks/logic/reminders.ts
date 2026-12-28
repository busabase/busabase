import "server-only";

/**
 * What a host's scheduler has to tell people about tasks, across all spaces:
 * what is due today, what did not get finished in time, and drafts whose person
 * nobody told. It only reads; the host sends each one once by its `key`.
 */

import { and, between, inArray, isNotNull, isNull } from "drizzle-orm";
import type { BusabaseTaskNotice } from "../../../context";
import { busabaseChangeRequests } from "../../../db/schema";
import { busabaseTasks, type TaskPO } from "../schema/tasks";
import type { Db } from "./access";
import { type TaskNoticeEvent, toTaskNotice } from "./announce";
import { dayIn, hourIn } from "./due";
import { activeClaim, turnOf, waitsForReview } from "./turn";
import { isSentBack, loadDrafts, PENDING_CHANGE_REQUESTS } from "./view";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Morning where the due day is meant. Wide enough to survive a stopped scheduler. */
const MORNING = { from: 9, until: 12 } as const;
/** An agent tells its person itself; this is for when it did not get to it. */
const DRAFT_UNTOLD_MS = 10 * MINUTE_MS;

export interface TaskReminder {
  /** Stays the same however often it is collected. */
  key: string;
  notice: TaskNoticeEvent;
}

const isMorning = (timeZone: string | null, at: Date): boolean => {
  const hour = hourIn(timeZone, at);
  return hour >= MORNING.from && hour < MORNING.until;
};

/** One message per person, space and morning, however many tasks it is about. */
const perPerson = (
  what: Extract<BusabaseTaskNotice, "due" | "overdue">,
  tasks: readonly TaskPO[],
  personOf: (task: TaskPO) => string,
): TaskReminder[] => {
  const groups = new Map<string, { personId: string; tasks: [TaskPO, ...TaskPO[]] }>();
  for (const task of tasks) {
    const personId = personOf(task);
    // Another time zone has another morning, so what is due there comes later.
    const key = ["task", what, task.spaceId, personId, task.dueDate, task.timeZone].join(":");
    const group = groups.get(key);
    if (group) group.tasks.push(task);
    else groups.set(key, { personId, tasks: [task] });
  }
  return [...groups].map(([key, { personId, tasks: theirs }]) => ({
    key,
    notice: toTaskNotice({
      spaceId: theirs[0].spaceId,
      what,
      tasks: theirs,
      recipientIds: [personId],
      actorId: null,
    }),
  }));
};

const collectDays = async (db: Db, at: Date): Promise<TaskReminder[]> => {
  const tasks = await db
    .select()
    .from(busabaseTasks)
    .where(
      and(
        isNull(busabaseTasks.closedAt),
        // Wide enough for every time zone; the exact day is compared below.
        between(
          busabaseTasks.dueDate,
          dayIn(null, new Date(at.getTime() - 2 * DAY_MS)),
          dayIn(null, new Date(at.getTime() + DAY_MS)),
        ),
      ),
    );
  // With a reviewer there is nothing left for either of the two to do.
  const open = tasks.filter((task) => !waitsForReview(task) && isMorning(task.timeZone, at));
  const today = open.filter(
    (task) =>
      task.assigneeId !== null &&
      task.dueDate === dayIn(task.timeZone, at) &&
      // It became theirs today, so today's message about it already went out.
      dayIn(task.timeZone, task.turnSince) !== task.dueDate,
  );
  const yesterday = new Date(at.getTime() - DAY_MS);
  const late = open.filter(
    (task) =>
      task.dueDate === dayIn(task.timeZone, yesterday) && task.requesterId !== task.assigneeId,
  );
  return [
    ...perPerson("due", today, (task) => task.assigneeId as string),
    ...perPerson("overdue", late, (task) => task.requesterId),
  ];
};

const collectUntoldDrafts = async (db: Db, at: Date): Promise<TaskReminder[]> => {
  const tasks = await db
    .select()
    .from(busabaseTasks)
    .where(
      and(
        isNull(busabaseTasks.closedAt),
        isNull(busabaseTasks.turnKnownAt),
        between(
          busabaseTasks.turnSince,
          new Date(at.getTime() - 2 * DAY_MS),
          new Date(at.getTime() - DRAFT_UNTOLD_MS),
        ),
        inArray(
          busabaseTasks.id,
          db
            .select({ id: busabaseChangeRequests.taskId })
            .from(busabaseChangeRequests)
            .where(
              and(
                isNotNull(busabaseChangeRequests.taskId),
                isNotNull(busabaseChangeRequests.heldFor),
                inArray(busabaseChangeRequests.status, [...PENDING_CHANGE_REQUESTS]),
              ),
            ),
        ),
      ),
    );
  const untold = tasks.filter(
    (task) =>
      task.assigneeId !== null && turnOf(task) === task.assigneeId && !activeClaim(task, at),
  );
  if (untold.length === 0) return [];
  const drafts = await loadDrafts(
    db,
    untold.map(({ id }) => id),
  );
  return untold.flatMap((task) => {
    // One they sent back waits for their agent, not for them.
    const held = (drafts.get(task.id) ?? []).filter(
      (draft) => draft.heldFor !== null && !isSentBack(draft.status),
    );
    const last = held.at(-1);
    if (!last || !task.assigneeId) return [];
    return [
      {
        // Reworked, or in somebody else's hands, it is a new one to look at.
        key: `task:draft:${task.id}:${last.id}:${last.updatedAt.getTime()}:${task.assigneeId}`,
        notice: toTaskNotice({
          spaceId: task.spaceId,
          what: "draft_ready",
          tasks: [task],
          recipientIds: [task.assigneeId],
          actorId: null,
          body: held.flatMap(({ message }) => (message ? [message] : [])).join("\n") || null,
          via: last.via,
        }),
      },
    ];
  });
};

export const collectTaskReminders = async (db: Db, at: Date): Promise<TaskReminder[]> => {
  const [days, drafts] = await Promise.all([collectDays(db, at), collectUntoldDrafts(db, at)]);
  return [...days, ...drafts];
};
