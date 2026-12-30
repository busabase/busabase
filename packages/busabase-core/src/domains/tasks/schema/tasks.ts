import type { TaskStatus, TaskVisibility } from "busabase-contract/domains/tasks/types";
import { sql } from "drizzle-orm";
import { date, index, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { spaceIdColumn } from "../../../db/space-column";

export interface TaskBriefPO {
  why?: string | null;
  materials?: string | null;
  doneWhen?: string | null;
}

export interface TaskSourceMeta {
  agent?: { id: string; name: string } | null;
  apiKeyName?: string | null;
}

/**
 * One person asking another for one thing in a space.
 *
 * What people say about it are comments (`busabase_comments.task_id`), what an
 * agent prepared for it are change requests (`busabase_change_requests.task_id`)
 * and its history are audit events (`busabase_audit_events.task_id`). None of
 * that is copied here.
 */
export const busabaseTasks = pgTable(
  "busabase_tasks",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    title: text("title").notNull(),
    brief: jsonb("brief").$type<TaskBriefPO>().notNull().default({}),
    /** Both are always people, whichever agent wrote the row. */
    requesterId: text("requester_id").notNull(),
    /** Null while nobody has it: somebody has to be found, or to take it. */
    assigneeId: text("assignee_id"),
    /** The host's group (team) it was given to. Stays when somebody of it takes the task. */
    assigneeTeamId: text("assignee_team_id"),
    /** `involved`: only the two people above, plus space managers. */
    visibility: text("visibility").$type<TaskVisibility>().notNull().default("public"),
    status: text("status").$type<TaskStatus>().notNull().default("open"),
    /** With `status` `waiting`: who has to answer. Null then means a reviewer. */
    waitingOnId: text("waiting_on_id"),
    /**
     * Whoever joined, in that order: by themselves, by being asked in it, or by
     * having had it before. One of the two people above can be among them.
     */
    participantIds: jsonb("participant_ids").$type<string[]>().notNull().default([]),
    dueDate: date("due_date", { mode: "string" }),
    /** The first day, only when it takes several. Never without `due_date`, never after it. */
    startDate: date("start_date", { mode: "string" }),
    /** Where that day begins, so that the reminder comes in the morning. */
    timeZone: text("time_zone"),
    /**
     * The content it is about. No foreign keys on purpose: a deleted document
     * must not take its tasks along, and a task that forgot what it was about
     * would become visible to every member.
     */
    nodeId: text("node_id"),
    recordId: text("record_id"),
    /** The comment it came from; that mention no longer waits for an answer. */
    sourceCommentId: text("source_comment_id"),
    /** Tasks asked for in one go. */
    groupId: text("group_id"),
    groupTitle: text("group_title"),
    /** Which agent is on it, and the id that lets it renew. Only while it works. */
    claimedBy: text("claimed_by"),
    claimId: text("claim_id"),
    claimExpiresAt: timestamp("claim_expires_at", { mode: "date" }),
    /** Since when it is the turn of whoever has it now. */
    turnSince: timestamp("turn_since", { mode: "date" }).defaultNow().notNull(),
    /**
     * When that PERSON learned of it. Their agent having read it does not count.
     * Once the task is finished: when whoever asked for it learned of that.
     */
    turnKnownAt: timestamp("turn_known_at", { mode: "date" }),
    closedAt: timestamp("closed_at", { mode: "date" }),
    /** Who finished it or called it off. Null when a reviewer's yes ended it. */
    closedById: text("closed_by_id"),
    sourceMeta: jsonb("source_meta").$type<TaskSourceMeta>(),
    idempotencyKey: text("idempotency_key"),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    index("busabase_tasks_space_assignee_idx").on(table.spaceId, table.assigneeId, table.status),
    index("busabase_tasks_space_requester_idx").on(table.spaceId, table.requesterId, table.status),
    index("busabase_tasks_space_waiting_idx").on(table.spaceId, table.waitingOnId, table.status),
    /** Which tasks somebody joined. */
    index("busabase_tasks_participants_idx").using("gin", table.participantIds),
    index("busabase_tasks_node_idx").on(table.nodeId),
    index("busabase_tasks_record_idx").on(table.recordId),
    index("busabase_tasks_group_idx").on(table.groupId),
    index("busabase_tasks_source_comment_idx").on(table.sourceCommentId),
    /** The list of what nobody has yet, which every member's home page shows. */
    index("busabase_tasks_space_unassigned_idx")
      .on(table.spaceId)
      .where(sql`${table.assigneeId} is null and ${table.closedAt} is null`),
    /** What the reminder job reads every minute: only what is still to be done. */
    index("busabase_tasks_due_open_idx")
      .on(table.dueDate)
      .where(sql`${table.closedAt} is null and ${table.dueDate} is not null`),
    uniqueIndex("busabase_tasks_idempotency_unique")
      .on(table.spaceId, table.requesterId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
  ],
);

export type TaskPO = typeof busabaseTasks.$inferSelect;
