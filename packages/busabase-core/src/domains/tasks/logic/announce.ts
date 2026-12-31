import "server-only";

/**
 * Telling people about tasks, after the change was saved. Never throws: a notice
 * that fails must not undo or fail what the person did.
 */

import {
  type BusabaseNotificationEvent,
  type BusabaseTaskNotice,
  type BusabaseTaskNoticeItem,
  getContextSpaceId,
} from "../../../context";
import { publishBusabaseLiveEvent } from "../../../logic/live-events";
import { emitNotificationEvent } from "../../../logic/node-subscriptions";
import { NOTIFICATION_IMMEDIATE_RECIPIENT_CAP } from "../../../logic/notification-recipients";
import type { TaskPO } from "../schema/tasks";
import { taskHref } from "./view";

const toNoticeItem = (task: TaskPO): BusabaseTaskNoticeItem => ({
  id: task.id,
  title: task.title,
  dueDate: task.dueDate,
  startDate: task.startDate,
  requesterId: task.requesterId,
  assigneeId: task.assigneeId,
  waitingOnId: task.waitingOnId,
  involved: task.visibility === "involved",
  brief: task.brief,
});

export type TaskNoticeEvent = Extract<BusabaseNotificationEvent, { kind: "task.notice" }>;

interface NoticeDetails {
  actorId: string | null;
  body?: string | null;
  via?: string | null;
  team?: string | null;
  hadItId?: string | null;
}

export const toTaskNotice = (
  args: NoticeDetails & {
    spaceId: string;
    what: BusabaseTaskNotice;
    tasks: readonly [TaskPO, ...TaskPO[]];
    recipientIds: string[];
  },
): TaskNoticeEvent => {
  const [first] = args.tasks;
  const { groupId } = first;
  const inOneGroup = groupId !== null && args.tasks.every((task) => task.groupId === groupId);
  return {
    kind: "task.notice",
    spaceId: args.spaceId,
    what: args.what,
    tasks: args.tasks.map(toNoticeItem),
    groupTitle: inOneGroup ? first.groupTitle : null,
    recipientIds: args.recipientIds,
    body: args.body ?? null,
    via: args.via ?? null,
    team: args.team ?? null,
    hadItId: args.hadItId ?? null,
    path:
      // Whoever hears of this cannot open it any more.
      args.what === "limited"
        ? "/tasks"
        : args.tasks.length === 1
          ? taskHref(first.id)
          : inOneGroup
            ? taskHref(groupId)
            : "/tasks",
    actorId: args.actorId,
  };
};

/** `to` in the order of who needs it most: a crowd is not all told. */
export const tellAboutTasks = async (
  args: NoticeDetails & {
    what: BusabaseTaskNotice;
    tasks: readonly TaskPO[];
    to: readonly (string | null)[];
  },
): Promise<void> => {
  const recipientIds = [...new Set(args.to)]
    .filter((id): id is string => id !== null && id !== args.actorId)
    .slice(0, NOTIFICATION_IMMEDIATE_RECIPIENT_CAP);
  const [first, ...rest] = args.tasks;
  if (!first || recipientIds.length === 0) return;
  await emitNotificationEvent(
    toTaskNotice({ ...args, spaceId: getContextSpaceId(), tasks: [first, ...rest], recipientIds }),
  );
};

/**
 * Open pages refetch. The event names no task: whoever listens reads again, and
 * the read decides what they may see.
 */
export const refreshTaskPages = async (actorId: string): Promise<void> => {
  try {
    await publishBusabaseLiveEvent({
      kind: "task.changed",
      spaceId: getContextSpaceId(),
      actorId,
      changeRequestId: null,
      baseId: null,
      nodeIds: [],
      recordIds: [],
      viewIds: [],
      operationCount: 0,
    });
  } catch {
    // Pages catch up on their next read.
  }
};
