import type { PersonalTaskLinkVO } from "busabase-contract/domains/personal-tasks/types";
import { sql } from "drizzle-orm";
import { date, index, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { TaskSourceMeta } from "../../tasks/schema/tasks";

/** Where it points, kept as the person saw it. Opening it checks access as always. */
export type PersonalTaskLinkPO = Omit<PersonalTaskLinkVO, "href" | "closed"> & { path: string };

/**
 * What somebody wrote down for themselves.
 *
 * It belongs to the person and to no space, so there is deliberately no
 * `space_id`: no query over the tasks of a space can ever reach it, and neither
 * an admin nor a backup of a space sees it.
 */
export const busabasePersonalTasks = pgTable(
  "busabase_personal_tasks",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    title: text("title").notNull(),
    note: text("note"),
    dueDate: date("due_date", { mode: "string" }),
    /** The first day, only when it takes several. Never without `due_date`, never after it. */
    startDate: date("start_date", { mode: "string" }),
    /** Where that day begins, so that the reminder comes in the morning. */
    timeZone: text("time_zone"),
    link: jsonb("link").$type<PersonalTaskLinkPO>(),
    /** Comes up when this task ends, instead of on a day. */
    followsTaskId: text("follows_task_id"),
    doneAt: timestamp("done_at", { mode: "date" }),
    sourceMeta: jsonb("source_meta").$type<TaskSourceMeta>(),
    idempotencyKey: text("idempotency_key"),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    index("busabase_personal_tasks_user_idx").on(table.userId, table.doneAt),
    /** What the reminder job reads: only what is still to be done. */
    index("busabase_personal_tasks_due_open_idx")
      .on(table.dueDate)
      .where(sql`${table.doneAt} is null and ${table.dueDate} is not null`),
    index("busabase_personal_tasks_follows_idx")
      .on(table.followsTaskId)
      .where(sql`${table.doneAt} is null and ${table.followsTaskId} is not null`),
    uniqueIndex("busabase_personal_tasks_idempotency_unique")
      .on(table.userId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
  ],
);

export type PersonalTaskPO = typeof busabasePersonalTasks.$inferSelect;
