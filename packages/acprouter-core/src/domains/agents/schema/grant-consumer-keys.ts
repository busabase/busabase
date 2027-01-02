import { index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { acprouterAgents } from "./agents";
import { acprouterConsumerApiKeys } from "./consumer-api-keys";
import { acprouterRouterEnrollmentGrants } from "./router-enrollment-grants";

/**
 * A consumer key an enrollment-grant holder attached to an agent that was
 * ALREADY bridged in the grant's Router space ("one-click connect": the
 * consumer never mints a pairing command, it borrows a machine the user
 * already connected). The sibling of `acprouterEnrollmentCompletions`, which
 * binds a key to a machine the grant itself enrolled.
 *
 * This row is what ties the key back to the grant, so revoking the grant
 * (or losing membership in its space) revokes the key too, and what lets the
 * runtime lease tell these keys apart from legacy dashboard-minted ones.
 * `revokedAt` is a tombstone, never a delete.
 */
export const acprouterGrantConsumerKeys = pgTable(
  "acprouter_grant_consumer_keys",
  {
    id: text("id").primaryKey(),
    grantId: text("grant_id")
      .notNull()
      .references(() => acprouterRouterEnrollmentGrants.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => acprouterAgents.id),
    consumerKeyId: text("consumer_key_id")
      .notNull()
      .references(() => acprouterConsumerApiKeys.id),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    revokedAt: timestamp("revoked_at", { mode: "date" }),
  },
  (table) => [
    uniqueIndex("acprouter_grant_consumer_keys_key_idx").on(table.consumerKeyId),
    index("acprouter_grant_consumer_keys_grant_idx").on(table.grantId),
  ],
);

export type GrantConsumerKeyPO = typeof acprouterGrantConsumerKeys.$inferSelect;
export type GrantConsumerKeyInsertPO = typeof acprouterGrantConsumerKeys.$inferInsert;
