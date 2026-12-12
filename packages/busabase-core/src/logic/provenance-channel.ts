/**
 * Agent-vs-human provenance — the ONE definition of "who wrote this change".
 *
 * `busabase_change_requests.source_meta #>> '{provenance,channel}'` is the only
 * column that tells a hand-made change from a delegated one: every other
 * authorship column (`submitted_by`, `nodes.created_by`, `records.created_by`)
 * names the human owner even when their agent did the writing. Space Insights,
 * the system-admin activation ladder (Cloud) and folder focus's "areas you
 * work in" (busabase-core `domains/folder-focus`) all split work on it, so the
 * fragments live here and both import them — two hand-copied versions of this
 * rule would drift, and the two screens would then disagree about how much of
 * the work agents did.
 */

import { sql } from "drizzle-orm";
import { busabaseChangeRequests } from "../db/schema";

/**
 * Channels that mean a human did it with their own hands. Everything else
 * (`openapi` / `sdk` / `cli` / `mcp` / `skill` / `webhook` / `automation` /
 * `import`) is a delegated write — an agent or a script acting for its owner.
 */
export const HAND_CHANNEL_VALUES = ["web_ui", "browser"] as const;

const HAND_CHANNELS: ReadonlySet<string> = new Set(HAND_CHANNEL_VALUES);

/** Rows written before provenance existed carry no channel; they came from the web UI. */
export const DEFAULT_CHANNEL = "web_ui";

export const isHandChannel = (channel: string): boolean => HAND_CHANNELS.has(channel);

/** `sourceMeta.provenance.channel`, defaulted for rows written before provenance existed. */
export const channelExpr = sql<string>`coalesce(${busabaseChangeRequests.sourceMeta} #>> '{provenance,channel}', ${DEFAULT_CHANNEL})`;

/**
 * SQL predicate: the change request came through an agent channel. The literal
 * list must stay equal to `HAND_CHANNEL_VALUES`; it is spelled out (not bound as
 * parameters) so the statement Insights sends is unchanged by the extraction.
 */
export const isAgentChannelSql = sql`coalesce(${busabaseChangeRequests.sourceMeta} #>> '{provenance,channel}', ${DEFAULT_CHANNEL}) not in ('web_ui', 'browser')`;
