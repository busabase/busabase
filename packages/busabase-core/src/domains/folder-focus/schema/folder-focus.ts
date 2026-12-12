import { jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { spaceIdColumn } from "../../../db/space-column";

/**
 * One row per (space, person): which folder they work in, and the folders they
 * entered recently. A VIEW preference only — it never moves, hides or shares a
 * node for anyone else.
 *
 * No foreign keys on purpose (same as `busabase_space_welcome`): a folder that
 * is later archived, purged or hidden from this person simply stops resolving
 * at read time, and comes back if it is restored.
 *
 * `focusFolderNodeId` null means "the whole space" — an explicit choice once a
 * row exists. A person with NO row never chose, which is what lets the space's
 * default folder (below) apply to new members without overriding anyone.
 */
export const busabaseFolderFocus = pgTable(
  "busabase_folder_focus",
  {
    spaceId: spaceIdColumn(),
    actorId: text("actor_id").notNull(),
    focusFolderNodeId: text("focus_folder_node_id"),
    /** Most-recent first, de-duplicated, capped by the logic. */
    recentFolderNodeIds: jsonb("recent_folder_node_ids").$type<string[]>().notNull().default([]),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.spaceId, table.actorId] })],
);

/** The folder members who never chose one open the space in. Managers set it. */
export const busabaseSpaceFolderFocusDefault = pgTable("busabase_space_folder_focus_default", {
  spaceId: spaceIdColumn().primaryKey(),
  folderNodeId: text("folder_node_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
