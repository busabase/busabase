import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createAttachmentsTable } from "open-domains/attachments/schema";
import { getContextTask } from "../context";
import { fileIdentityText } from "../domains/assets/schema/file-identity-expression";
// Base-domain tables are referenced by the kernel CR tables (lazy FK thunks); the
// import cycle with ../domains/base/schema resolves at runtime via live bindings.
import { busabaseBases, busabaseRecords, busabaseViews } from "../domains/base/schema";
import { busabaseTasks } from "../domains/tasks/schema/tasks";
import type { VaultValuePayload } from "../domains/vault/schema/vault-items";
import { spaceIdColumn } from "./space-column";

// Node type union is owned by the node-type registry (single source of truth).
export type { NodeType as BusabaseNodeType } from "busabase-contract/domains";

import type { NodeType as BusabaseNodeType } from "busabase-contract/domains";
import type { NodeIcon } from "busabase-contract/types";
export type BusabaseChangeRequestTargetType = "base" | "node";

export const busabaseOperationKindEnum = pgEnum("busabase_operation_kind", [
  "record_create",
  "record_update",
  "record_delete",
  "record_variant",
  "view_create",
  "view_update",
  "view_delete",
  "view_restore",
  "node_create",
  "node_rename",
  "node_delete",
  "node_restore",
  "node_move",
  "skill_file_create",
  "skill_file_update",
  "skill_file_delete",
  "skill_metadata_update",
  "drive_file_create",
  "drive_file_update",
  "drive_file_delete",
  "drive_metadata_update",
  "airapp_file_create",
  "airapp_file_update",
  "airapp_file_delete",
  "airapp_metadata_update",
  "doc_update",
  // Folder readme body (`…/folder/readme.md`). Same string-body shape as
  // `doc_update`, not `*_document_update` — that family is the JSON document
  // merge for whiteboard/workflow/html.
  "folder_update",
  // One operation kind per rich-node document type (whiteboard/workflow/html),
  // mirroring the `skill_file_*`/`drive_file_*`/`airapp_file_*` and
  // `*_metadata_update` families above rather than a single generic
  // `document_update` — the merge dispatcher in `cr-lifecycle.ts` matches
  // these by regex (`/^[a-z0-9-]+_document_update$/`), the same shape it
  // already uses for `_file_*` and `_metadata_update`, and a per-type kind is
  // what lets the ChangeRequest/audit history and node-type operation labels
  // (`domains/*/definition.ts`) say "Update whiteboard" instead of a type-less
  // "Update document".
  "whiteboard_document_update",
  "workflow_document_update",
  "html_document_update",
  // A File node's new version: the node points at a newly uploaded Asset and
  // the replaced one stays mounted as a `file:version` usage. Its own kind (not
  // a `*_file_update`, which is the path-addressed file-tree family the merge
  // dispatcher routes by regex).
  "file_version_update",
  "base_add_field",
  "base_delete_field",
  "base_update_field",
  "base_convert_field",
  "base_reorder_fields",
  "base_restore_field",
  "base_archive",
  "base_restore",
  "record_restore",
  "record_layout_create",
  "record_layout_update",
  "record_layout_delete",
  "record_layout_restore",
]);
export const busabaseChangeRequestStatusEnum = pgEnum("busabase_change_request_status", [
  "in_review",
  "changes_requested",
  "approved",
  "rejected",
  "merged",
  "abandoned",
  "conflict",
]);
export const busabaseReviewVerdictEnum = pgEnum("busabase_review_verdict", [
  "approved",
  "rejected",
]);
export const busabaseCommentSubjectEnum = pgEnum("busabase_comment_subject", [
  "record",
  "change_request",
  "operation",
  "commit",
  "node",
  "task",
]);
export const busabaseCommentMentionTargetEnum = pgEnum("busabase_comment_mention_target", [
  "member",
  "agent",
]);
export const busabaseCommentMentionDispatchEnum = pgEnum("busabase_comment_mention_dispatch", [
  "not_applicable",
  "queued",
  "linked",
  "failed",
]);

export const busabaseNodes = pgTable(
  "busabase_nodes",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    parentId: text("parent_id").references((): AnyPgColumn => busabaseNodes.id, {
      onDelete: "cascade",
    }),
    type: text("type").$type<BusabaseNodeType>().notNull(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    // Free-form extension data — the caller's bag. What is declared below is
    // only what the product itself still touches; everything else a caller puts
    // here is theirs and is passed through untouched.
    //
    // The optional keys are deliberately few, and shrinking. `visibility` and
    // `entryFile` were product-enforced fields that spec D1 says must not live
    // in a free-form bag, and both moved: visibility to the
    // `explicitVisibility` column, entryFile to the node TYPE's config. Four
    // more — `attachmentId`, `fileName`, `mimeType`, `contentHash` — were
    // declared here and never read or written by anything; a type that claims
    // to hold product state it does not hold is how the next reader concludes
    // this bag is authoritative when it is not.
    metadata: jsonb("metadata")
      .$type<
        Record<string, unknown> & {
          /**
           * Create-time only, and promoted immediately: every create path calls
           * `initializeNodeAcl`, which lifts this into the
           * `explicitVisibility` COLUMN. `PATCH /nodes/{id}/metadata` refuses
           * the key outright — writing it there set the declared value and none
           * of the materialized ACL, which read as a 200 saying the node was
           * private while it was not.
           */
          visibility?: "private" | "workspace" | "public";
          /**
           * A label the USER writes and the product never interprets — no
           * semver comparison, no upgrade check, no staleness detection
           * anywhere. Exactly what a free-form bag is for, which is why the
           * metadata PATCH door is closed to it while the field itself stays.
           */
          version?: string;
          /** Create-time input for a file node; the durable truth is the asset-usage row. */
          assetId?: string;
          /** Read by the asset text cache, on ASSET metadata rather than a node's. */
          size?: number;
        }
      >()
      .notNull()
      .default({}),
    // System settings for this node — a CLOSED set of keys Busabase itself
    // understands, deliberately not `metadata`.
    //
    // `metadata` is `Record<string, unknown> &` on purpose: it is the open bag
    // callers may put their own keys in, and `PATCH /nodes/{id}/metadata`
    // merges whatever it is handed with only `write` permission. That is the
    // right shape for user data and the wrong one for anything Busabase acts
    // on — `metadata.visibility` had to be pulled out into
    // `explicitVisibility` for exactly this reason, because the generic
    // endpoint handed a `write`-level actor a door into an ACL input.
    //
    // So this column exists as its own thing with its own writer, and the
    // generic metadata endpoint cannot address it at all. The type is a closed
    // interface rather than an index signature so that adding a key is a
    // deliberate schema change, not something a caller can do by sending one.
    settings: jsonb("settings")
      .$type<{
        /**
         * Which engine this AirApp runs on, when a human has chosen.
         *
         * Absent means "follow the app": `airapp.json`'s `preferredEngine`
         * decides, or the default does. Present means a person overrode it in
         * the node settings dialog, and it outranks the manifest from then on.
         * That difference is why absence has to stay distinguishable from any
         * particular value: `null` and `"browser"` mean different things here,
         * so the column stores the absence rather than defaulting it away.
         */
        airappEngine?: "browser" | "local" | "remote" | "site";
      }>()
      .notNull()
      .default({}),
    /**
     * This node's custom scenario prompts, replacing the node type's defaults
     * in the "Ask agent" dialog. Its own column rather than a `settings` key,
     * and the reason is size, not taste: `settings` rides along on every
     * `NodeVO`, so it is shipped once per node on every sidebar load, while
     * this list is capped at 50 prompts x 8 KiB of body PER LOCALE. A value
     * that large has to be excluded from list reads, and a jsonb key inside
     * another column cannot be excluded — only a column can.
     *
     * So list queries select columns explicitly and leave this one out; the
     * dialog fetches it when it opens (`nodes.getAgentPrompts`). It lived in
     * `metadata` before, where it had both problems at once: unbounded shape
     * and no way to leave it behind.
     *
     * Shape is validated by `customAgentPromptsSchema` at the write endpoint;
     * readers still `.safeParse` it, because jsonb written before that endpoint
     * existed (or by a direct SQL edit) must degrade to the type defaults
     * rather than crash the dialog.
     */
    agentPrompts: jsonb("agent_prompts").$type<unknown[]>(),
    // This node's custom avatar (emoji or cropped/uploaded image), or NULL
    // when it has none — every host falls back to the type-default icon
    // (`nodeIconForType`) in that case. A real (nullable, no-default) column
    // rather than a `metadata` key: unlike `metadata` it needs no merge
    // semantics (a rename operation either sets the whole thing or leaves it
    // untouched — see the `rename` change-request operation's `icon` field),
    // and keeping it separate from `metadata` avoids the same
    // write-permission-leak class of bug `explicitVisibility` was split out
    // to fix (`PATCH /nodes/{id}/metadata` vs. the stricter rename/CR path).
    icon: jsonb("icon").$type<NodeIcon>(),
    position: integer("position").notNull().default(0),
    // This node's OWN declared visibility — the node ACL's only explicit input,
    // and the thing `effectiveVisibility` below is computed FROM.
    //
    // NULL = this node declares nothing and simply inherits its ancestors'.
    //
    // Lived in `metadata.visibility` until 2026-08. It is access control, which
    // is the opposite of what a free-form extension bag is for, and keeping it
    // there had a concrete cost: `PATCH /nodes/{id}/metadata` needs only
    // `write` while `POST /nodes/{id}/visibility` needs `manage`, so the bag
    // handed a `write`-level actor a door into an ACL input. That door is shut
    // (see `updateNodeMetadata`), but a guard that has to remember to refuse a
    // key is weaker than a column the generic endpoint cannot address at all.
    explicitVisibility: text("explicit_visibility").$type<"private" | "workspace" | "public">(),
    // Materialized access-control visibility: the STRICTEST `explicitVisibility`
    // along this node's ancestor chain (self included),
    // private > workspace > public. NULL = nothing explicit anywhere in the
    // chain = "follow the space default" (open mode: visible to members;
    // restricted mode: hidden like private). Recomputed on create / move /
    // visibility change by `recomputeSpaceNodeAcl` (logic/node-acl.ts)
    // — read paths only ever check this column, never walk the tree. Kept as a
    // real column (not in the metadata jsonb) so the visibility index below is
    // a plain btree, not a jsonb expression index.
    effectiveVisibility: text("effective_visibility").$type<"private" | "workspace" | "public">(),
    // The SECOND, orthogonal axis: whether this node is reachable by an
    // anonymous visitor over a public link, and what they may do. Materialized
    // from the nearest `busabase_node_shares` row on this node's ancestor chain
    // (self included) by `recomputeEffectivePublicScope`, so sharing a folder
    // opens its descendants at their own URLs without a read-time tree walk.
    //
    // Deliberately NOT folded into `effectiveVisibility`: that axis says how
    // wide a node is *inside the space* (private < workspace < public), and
    // collapsing the two would make "private to most members, but reachable via
    // a public link" inexpressible — which is a case we explicitly support.
    // NULL = not public.
    effectivePublicScope: text("effective_public_scope").$type<"read" | "submit">(),
    // Whether the share that opened this node (the same nearest-live-share the
    // scope above resolves to) carries a password. Materialized on the node for
    // the same reason the scope is: the read gate is a single SQL predicate over
    // this table and cannot walk ancestors. The hash itself stays on
    // `busabase_node_shares` — this is only the "is a password in the way?" bit
    // the ACL needs, never the secret.
    effectivePublicRequiresPassword: boolean("effective_public_requires_password")
      .notNull()
      .default(false),
    // Who created this node. Nullable, and stays nullable: it is backfilled from
    // each node's `node_create` commit, and a node whose creating commit was
    // pruned genuinely has no answer. NULL means "unknown", never "nobody" —
    // the author filter treats it as unmatchable rather than inventing a
    // creator, because answering "nobody wrote that" when the truth is "this
    // row cannot tell" is the failure this search work keeps removing.
    //
    // Not an FK to the users table: `busabase_commits.author` is a free-form
    // actor id (agents and API keys write commits too, not just seat-holding
    // users), so an FK would reject exactly the rows the backfill produces.
    createdBy: text("created_by"),
    // Who reviews what is proposed in here, unless a change names somebody
    // itself: one person or one group. NULL on both = whatever the nearest folder
    // above says. Says who is asked, never who may approve.
    defaultReviewerId: text("default_reviewer_id"),
    defaultReviewerTeamId: text("default_reviewer_team_id"),
    // Soft-archive marker. Set when the owning base is archived (base nodes are
    // kept, not deleted, since commits FK-restrict the base). Partial slug index
    // below frees the slug for reuse while archived.
    archivedAt: timestamp("archived_at", { mode: "date" }),
    // Permanent-delete marker ("Trash → Delete forever"). Only ever set once the
    // row is already archived, and never cleared — the row (and its history) is
    // kept forever, just hidden from every list/tree/search query. This makes
    // "purge" a soft, reversible-at-the-data-level operation for ALL node types
    // (including Base, sidestepping the commits FK-restrict that blocks a hard
    // delete) instead of a real `db.delete()`.
    deletedAt: timestamp("deleted_at", { mode: "date" }),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    uniqueIndex("busabase_nodes_space_type_slug_uniq")
      .on(base.spaceId, base.type, base.slug)
      .where(sql`${base.archivedAt} IS NULL`),
    index("busabase_nodes_parent_position_idx").on(base.parentId, base.position),
    index("busabase_nodes_effective_visibility_idx").on(base.spaceId, base.effectiveVisibility),
    index("busabase_nodes_effective_public_scope_idx").on(base.spaceId, base.effectivePublicScope),
    // Few nodes have one, and the space menu asks for one person's in all spaces.
    index("busabase_nodes_default_reviewer_idx")
      .on(base.defaultReviewerId)
      .where(sql`${base.defaultReviewerId} is not null`),
    index("busabase_nodes_file_identity_trgm_idx")
      .using("gin", sql`(${fileIdentityText(base.name, base.description, base.slug)}) gin_trgm_ops`)
      .where(sql`${base.type} in ('file', 'drive') and ${base.archivedAt} is null`),
  ],
);

/**
 * Search projection for node CONTENT — one row per content-bearing node
 * (`doc` / `folder` / `html` / `whiteboard` / `workflow`).
 *
 * Why a table and not a column on `busabase_nodes`: that table is read on the
 * hot path with a bare `.select()` (the sidebar tree via `listNodes`, and
 * `listNodeSummaries` — the list that exists specifically to be the cheap one).
 * A large TEXT column there would be detoasted and shipped on every sidebar
 * render. See `content/spec/node-content-search.md` D1.
 *
 * `contentText` holds the SAME extracted text grep scans (via
 * `logic/node-content.ts`'s `NODE_CONTENT_ADAPTERS`), truncated to
 * `VALUE_TEXT_INDEX_LIMIT`. Storing anything else would let search and grep
 * disagree about what a workspace contains.
 */
export const busabaseNodeContentSearch = pgTable(
  "busabase_node_content_search",
  {
    nodeId: text("node_id")
      .primaryKey()
      .references((): AnyPgColumn => busabaseNodes.id, { onDelete: "cascade" }),
    spaceId: spaceIdColumn(),
    nodeType: text("node_type").$type<BusabaseNodeType>().notNull(),
    contentText: text("content_text"),
    /** sha256 of the FULL pre-truncation text — skips no-op reindexes. */
    contentHash: text("content_hash"),
    /** True when the source content was longer than the projected prefix. */
    truncated: boolean("truncated").notNull().default(false),
    indexedAt: timestamp("indexed_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    // Mirrors busabase_field_values exactly (domains/base/schema.ts).
    //
    // NEVER add a btree index on `contentText`: a multi-byte-heavy value at the
    // projection limit overflows Postgres's ~2,704-byte btree row-size limit and
    // ABORTS THE WRITE (the 2026-07-15 news-merge incident recorded on
    // busabase_field_values). GIN has no such constraint.
    //
    // Both GIN indexes are required, and the trigram one especially: Postgres has
    // no CJK segmenter, so `to_tsvector('simple', …)` turns a whole Chinese run
    // into ONE lexeme and silently drops words past 2,047 chars. Measured, a CJK
    // term scores 0 hits through the tsvector branch and every hit through the
    // ilike/trigram branch — Chinese search rides entirely on this second index.
    // See spec D2a.
    index("busabase_node_content_search_fts_idx").using(
      "gin",
      sql`to_tsvector('simple', coalesce(${base.contentText}, ''))`,
    ),
    index("busabase_node_content_search_trgm_idx").using(
      "gin",
      sql`${base.contentText} gin_trgm_ops`,
    ),
    index("busabase_node_content_search_space_idx").on(base.spaceId),
  ],
);
export type NodeContentSearchPO = typeof busabaseNodeContentSearch.$inferSelect;

/**
 * Public link sharing — the orthogonal companion to `busabase_node_principals`.
 *
 * One row per node (`nodeId` unique): sharing is an ATTRIBUTE of the resource,
 * not a new addressable entity, which is what lets the public link stay the
 * node's own canonical URL. Revoking flips `scope` back to "none" IN PLACE —
 * the row and its id survive, so re-enabling yields the same working link and
 * members are never affected either way.
 *
 * Modelled on Feishu's split: the collaborator list (principals) and link
 * sharing are independent axes, so a node can be tightly held inside the space
 * and still be publicly linkable. `passwordHash`/`expiresAt` live here rather
 * than on `busabase_nodes` so the hot ACL path keeps reading one small column
 * (`effectivePublicScope`) instead of this table.
 */
export const busabaseNodeShares = pgTable(
  "busabase_node_shares",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    nodeId: text("node_id")
      .notNull()
      .unique()
      .references(() => busabaseNodes.id, { onDelete: "cascade" }),
    /** "none" = revoked (row kept on purpose). Feishu's org tier can slot in later. */
    scope: text("scope").$type<"none" | "public">().notNull().default("none"),
    /**
     * What an anonymous visitor may do. Tops out at `submit` — opening a
     * ChangeRequest — because a public visitor resolves no write level on the
     * target, so there is no public tier that writes directly. (Feishu's
     * equivalent ceiling is "can edit".)
     */
    capability: text("capability").$type<"read" | "submit">().notNull().default("read"),
    /**
     * scrypt verifier (`salt:hash`). Only meaningful while `scope = "public"`.
     * Stays the ONE thing a visitor's password is checked against, and the
     * source of `passwordVersion` (the signed unlock cookie's revocation
     * check) — `passwordCiphertext` below never takes part in unlocking.
     */
    passwordHash: text("password_hash"),
    /**
     * The same password, reversibly encrypted with the Vault helpers
     * (`domains/vault/logic/vault-crypto.ts`: aes-256-gcm under the server's
     * Vault key; a plain payload when the server has no key, exactly as Vault
     * secrets are stored there). It exists so a node manager can see and copy
     * the password again later — a hash can only ever be checked, so the owner
     * who set it could not send the link and its password on afterwards.
     *
     * Written and cleared together with `passwordHash`. NULL alongside a set
     * hash is a legitimate state: a row from before this column existed. Such
     * a link stays locked exactly as before; only the "show password" half is
     * unavailable until the password is changed.
     */
    passwordCiphertext: jsonb("password_ciphertext").$type<VaultValuePayload>(),
    expiresAt: timestamp("expires_at", { mode: "date" }),
    createdBy: text("created_by").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [index("busabase_node_shares_space_scope_idx").on(base.spaceId, base.scope)],
);

export type NodeSharePO = typeof busabaseNodeShares.$inferSelect;

/**
 * Node-level access grants — "who can do what on this node" (any node type:
 * folder/base/doc/drive/skill/airapp/file). Modeled on buda-core's
 * `node_principals` (agents), adapted to busabase's tree.
 *
 * `role` reuses the existing `ApiKeyPermissionLevel` ladder
 * (`read < changeRequest < write < manage`, busabase-contract
 * access-control/api-key-level) instead of inventing a second
 * owner/editor/viewer vocabulary — "how far can this identity go on this
 * node" is the same question the API-key levels already answer, and
 * `hasApiKeyLevel` is reused as the comparison.
 *
 * `principalId` is an OPAQUE string (a user id, or the space id for
 * `principalType: "space"` = "everyone in this space") — deliberately NOT a
 * foreign key into any auth schema, preserving busabase-core's documented
 * auth-agnostic rule (same precedent as buda-core's node_principals).
 * For `"team"` it is a group id. Which groups a person is in is the host's to
 * answer (`actorTeamIds` in BusabaseContext); a grant to a group nobody resolves
 * simply matches no one.
 *
 * A space owner/admin (`isSpaceManager` in BusabaseContext, host-injected)
 * always short-circuits to `manage` — no principal row needed.
 *
 * Grants INHERIT down the tree by materialization, mirroring the
 * `effectiveVisibility` column's write-time philosophy: a grant defined on a
 * folder is copied to every descendant node as extra rows with
 * `sourceNodeId` = the folder (a DIRECT grant has `sourceNodeId === nodeId`).
 * `recomputeSpaceNodeAcl` (logic/node-acl.ts) rebuilds the inherited rows on
 * node create / move / grant change, so every read stays a single
 * per-node EXISTS — no recursive ancestor walk on the hot path. Removing the
 * source grant removes the whole inherited set (`sourceNodeId` match).
 */
export const busabaseNodePrincipals = pgTable(
  "busabase_node_principals",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    nodeId: text("node_id")
      .notNull()
      .references(() => busabaseNodes.id, { onDelete: "cascade" }),
    // The node this grant was DEFINED on: equal to nodeId for a direct grant,
    // an ancestor's id for a materialized inherited copy.
    sourceNodeId: text("source_node_id")
      .notNull()
      .references(() => busabaseNodes.id, { onDelete: "cascade" }),
    principalType: text("principal_type").$type<"user" | "team" | "space">().notNull(),
    principalId: text("principal_id").notNull(),
    role: text("role").$type<"read" | "changeRequest" | "write" | "manage">().notNull(),
    grantedBy: text("granted_by").notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    uniqueIndex("busabase_node_principals_node_principal_source_uniq").on(
      base.nodeId,
      base.principalType,
      base.principalId,
      base.sourceNodeId,
    ),
    index("busabase_node_principals_node_idx").on(base.nodeId),
    index("busabase_node_principals_principal_idx").on(base.principalType, base.principalId),
  ],
);

/**
 * Per-actor node favorites (Notion-style "⭐ Favorites") — a
 * `(nodeId, actorId)` composite-unique row plus this schema's existing
 * `spaceIdColumn()` tenant convention. A row is purely additive
 * (never moves/hides the node from its real tree position); read paths join
 * back to `busabaseNodes` and apply the same archived/deleted/visibility
 * filtering the tree already uses, so a favorited node that's later archived,
 * purged, or (cloud) hidden from this actor silently drops out of the list
 * without ever deleting this row (the grant/visibility might come back).
 */
export const busabaseFavorites = pgTable(
  "busabase_favorites",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    nodeId: text("node_id")
      .notNull()
      .references(() => busabaseNodes.id, { onDelete: "cascade" }),
    actorId: text("actor_id").notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    uniqueIndex("busabase_favorites_node_actor_uniq").on(base.nodeId, base.actorId),
    index("busabase_favorites_actor_idx").on(base.actorId),
  ],
);

/**
 * Per-actor node subscriptions — who hears about a node's Change Requests and
 * direct changes (see `logic/node-subscriptions.ts` and the Busabase Cloud
 * app's notification delivery policy spec).
 *
 * Same `(nodeId, actorId)` composite-unique shape as `busabaseFavorites`.
 * A row on a folder covers its descendants: subscribers are resolved at send
 * time by walking the CURRENT ancestor chain, and the nearest row wins — so a
 * muted row on a child silences an inherited folder subscription for that
 * child only. The expanded result is never stored, which is what makes a node
 * move change its audience automatically.
 *
 * - `source`: `auto` (created by creating/submitting/commenting/voting) or
 *   `manual` (the node menu's Subscribe, or an Unsubscribe that had to create
 *   the row to hold its mute).
 * - `mutedAt`: the persistent opt-out. Auto triggers never clear it; only a
 *   manual Subscribe does.
 * - `lastInteractedAt`: bumped by every auto trigger; orders recipients when
 *   an event has more eligible people than the immediate-delivery cap.
 */
export const busabaseNodeSubscriptions = pgTable(
  "busabase_node_subscriptions",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    nodeId: text("node_id")
      .notNull()
      .references(() => busabaseNodes.id, { onDelete: "cascade" }),
    actorId: text("actor_id").notNull(),
    source: text("source").$type<"auto" | "manual">().notNull(),
    mutedAt: timestamp("muted_at", { mode: "date" }),
    lastInteractedAt: timestamp("last_interacted_at", { mode: "date" }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    uniqueIndex("busabase_node_subscriptions_node_actor_uniq").on(base.nodeId, base.actorId),
    index("busabase_node_subscriptions_actor_idx").on(base.actorId),
  ],
);

export const busabaseCommits = pgTable(
  "busabase_commits",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    baseId: text("base_id").references(() => busabaseBases.id, { onDelete: "restrict" }),
    targetType: text("target_type")
      .$type<BusabaseChangeRequestTargetType>()
      .notNull()
      .default("base"),
    nodeId: text("node_id").references(() => busabaseNodes.id, { onDelete: "cascade" }),
    operationId: text("operation_id"),
    parentCommitId: text("parent_commit_id"),
    // The full payload of this change. Its shape is polymorphic and determined by
    // the sibling `operation` column — see `logic/commit-payload-schemas.ts` for the
    // per-operation Zod schemas that validate it on write and parse it on merge.
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    operation: busabaseOperationKindEnum("operation").notNull().default("record_create"),
    message: text("message").notNull().default(""),
    author: text("author").notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    index("busabase_commits_base_created_idx").on(base.baseId, base.createdAt),
    index("busabase_commits_node_created_idx").on(base.nodeId, base.createdAt),
    index("busabase_commits_operation_idx").on(base.operationId),
    index("busabase_commits_created_idx").on(base.createdAt),
    // A backup reads all commits of one space; without this, those of every space.
    index("busabase_commits_space_idx").on(base.spaceId),
  ],
);

export const busabaseChangeRequests = pgTable(
  "busabase_change_requests",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    baseId: text("base_id").references(() => busabaseBases.id, { onDelete: "cascade" }),
    targetType: text("target_type")
      .$type<BusabaseChangeRequestTargetType>()
      .notNull()
      .default("base"),
    nodeId: text("node_id").references(() => busabaseNodes.id, { onDelete: "cascade" }),
    status: busabaseChangeRequestStatusEnum("status").notNull().default("in_review"),
    submittedBy: text("submitted_by").notNull(),
    sourceMeta: jsonb("source_meta").$type<Record<string, unknown>>().notNull().default({}),
    reviewPolicySnapshot: jsonb("review_policy_snapshot")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    mergeSummary: jsonb("merge_summary").$type<Record<string, unknown>>().notNull().default({}),
    rejectedReason: text("rejected_reason"),
    reviewedAt: timestamp("reviewed_at", { mode: "date" }),
    mergedAt: timestamp("merged_at", { mode: "date" }),
    // Optional client-supplied dedup key for createChangeRequest/createBulkChangeRequest
    // retries (e.g. after a timeout, or a false-500 the caller can't tell apart from a
    // real failure). Scoped by (baseId, submittedBy) via the partial unique index below —
    // NULL (the common case, no idempotency key supplied) is unconstrained.
    idempotencyKey: text("idempotency_key"),
    /**
     * The task this change was made for, and who has to say yes before it counts
     * as proposed. Both are stamped from the request (`x-busabase-task`) like
     * `space_id`, so no insert site can forget them. While `held_for` is set only
     * that person can approve the change and no reviewer is shown it.
     */
    taskId: text("task_id")
      .references(() => busabaseTasks.id, { onDelete: "set null" })
      .$defaultFn(() => getContextTask()?.id ?? sql`null`),
    heldFor: text("held_for").$defaultFn(() => getContextTask()?.heldFor ?? sql`null`),
    /**
     * Who was asked to review it, as on a task: one person, or a group of which
     * whoever is first takes it (then both are set). Null on both means the default
     * of its content, see `logic/change-reviewers.ts`. Says who is asked, never who
     * may approve.
     */
    reviewerId: text("reviewer_id"),
    reviewerTeamId: text("reviewer_team_id"),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    index("busabase_change_requests_task_idx")
      .on(base.taskId)
      .where(sql`${base.taskId} is not null`),
    // Covers tenant-scoped first-page, keyset, and numbered-page scans ordered
    // by createdAt/id. PostgreSQL can scan this ascending btree backwards for
    // the all-DESC order used by both list procedures.
    index("busabase_change_requests_space_created_id_idx").on(
      base.spaceId,
      base.createdAt,
      base.id,
    ),
    // The activity feed, newest first.
    index("busabase_change_requests_space_updated_id_idx").on(
      base.spaceId,
      base.updatedAt,
      base.id,
    ),
    index("busabase_change_requests_base_created_idx").on(base.baseId, base.createdAt),
    index("busabase_change_requests_node_created_idx").on(base.nodeId, base.createdAt),
    index("busabase_change_requests_status_created_idx").on(base.status, base.createdAt),
    uniqueIndex("busabase_change_requests_idempotency_uniq")
      .on(base.baseId, base.submittedBy, base.idempotencyKey)
      .where(sql`${base.idempotencyKey} IS NOT NULL`),
  ],
);

export const busabaseOperations = pgTable(
  "busabase_operations",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    changeRequestId: text("change_request_id")
      .notNull()
      .references(() => busabaseChangeRequests.id, { onDelete: "cascade" }),
    baseId: text("base_id").references(() => busabaseBases.id, { onDelete: "cascade" }),
    targetType: text("target_type")
      .$type<BusabaseChangeRequestTargetType>()
      .notNull()
      .default("base"),
    nodeId: text("node_id").references(() => busabaseNodes.id, { onDelete: "cascade" }),
    operation: busabaseOperationKindEnum("operation").notNull(),
    status: text("status").notNull().default("pending"),
    targetRecordId: text("target_record_id"),
    targetViewId: text("target_view_id").references(() => busabaseViews.id, {
      onDelete: "set null",
    }),
    filePath: text("file_path"),
    sourceRecordId: text("source_record_id"),
    sourceCommitId: text("source_commit_id"),
    baseCommitId: text("base_commit_id"),
    headCommitId: text("head_commit_id")
      .notNull()
      .references(() => busabaseCommits.id, { onDelete: "restrict" }),
    deleteMode: text("delete_mode").notNull().default("archive"),
    mergedRecordId: text("merged_record_id"),
    mergedViewId: text("merged_view_id").references(() => busabaseViews.id, {
      onDelete: "set null",
    }),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    index("busabase_operations_change_request_position_idx").on(
      base.changeRequestId,
      base.position,
    ),
    index("busabase_operations_node_file_idx").on(base.nodeId, base.filePath),
    index("busabase_operations_target_record_idx").on(base.targetRecordId),
    // The history of a record asks for all three. Without an index for each,
    // PostgreSQL reads the operations of every space instead.
    index("busabase_operations_merged_record_idx")
      .on(base.mergedRecordId)
      .where(sql`${base.mergedRecordId} is not null`),
    index("busabase_operations_source_record_idx")
      .on(base.sourceRecordId)
      .where(sql`${base.sourceRecordId} is not null`),
    index("busabase_operations_target_view_idx").on(base.targetViewId),
    index("busabase_operations_head_commit_idx").on(base.headCommitId),
    // Space-scoped time-window scans — the shape a multi-tenant host's "what did
    // this space do in the last N days" report needs. `busabase_change_requests`
    // already covers it via `…_space_created_id_idx`; this table had no
    // `space_id` or `created_at` index at all, so the same report was forced
    // into a sequential scan over every tenant's rows. Measured on 315k
    // operations across 60 spaces: 55.2ms / 6456 blocks → 11.8ms / 648 blocks.
    index("busabase_operations_space_created_idx").on(base.spaceId, base.createdAt),
    // The activity feed, newest first.
    index("busabase_operations_space_updated_id_idx").on(base.spaceId, base.updatedAt, base.id),
  ],
);

export interface CommentSourceMeta {
  agent?: { id: string; name: string } | null;
  apiKeyName?: string | null;
  /** The words of a review of the Change Request it is on, and what that review said. */
  review?: "approved" | "rejected";
}

export const busabaseComments = pgTable(
  "busabase_comments",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    subjectType: busabaseCommentSubjectEnum("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    recordId: text("record_id").references(() => busabaseRecords.id, { onDelete: "cascade" }),
    changeRequestId: text("change_request_id").references(() => busabaseChangeRequests.id, {
      onDelete: "cascade",
    }),
    operationId: text("operation_id").references(() => busabaseOperations.id, {
      onDelete: "cascade",
    }),
    commitId: text("commit_id").references(() => busabaseCommits.id, { onDelete: "cascade" }),
    /** Set only for a comment on a node itself; archiving keeps it, purging removes it. */
    nodeId: text("node_id").references(() => busabaseNodes.id, { onDelete: "cascade" }),
    /** Set only for what people say in a task: one flat conversation, no replies. */
    taskId: text("task_id").references(() => busabaseTasks.id, { onDelete: "cascade" }),
    /**
     * Null = the comment opens a discussion; otherwise the id of the comment
     * that opened it. One level only: a reply to a reply stores the same root.
     * No foreign key on purpose: comments are never hard-deleted on their own
     * (see `deletedAt`), a self-reference would only constrain restore order.
     */
    rootCommentId: text("root_comment_id"),
    authorId: text("author_id").notNull(),
    body: text("body").notNull(),
    /** Where it came from. The agent client is a self-reported label, never identity. */
    sourceMeta: jsonb("source_meta").$type<CommentSourceMeta>(),
    /** Discussion state. Only ever set on the comment that opened it. */
    resolvedAt: timestamp("resolved_at", { mode: "date" }),
    resolvedBy: text("resolved_by"),
    editedAt: timestamp("edited_at", { mode: "date" }),
    /** Deleting also clears `body` and the mentions; the row stays as a placeholder for replies. */
    deletedAt: timestamp("deleted_at", { mode: "date" }),
    /** Caller-chosen key that makes a retried post return the first comment. */
    idempotencyKey: text("idempotency_key"),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    index("busabase_comments_subject_created_idx").on(
      base.subjectType,
      base.subjectId,
      base.createdAt,
    ),
    index("busabase_comments_record_created_idx").on(base.recordId, base.createdAt),
    index("busabase_comments_change_request_created_idx").on(base.changeRequestId, base.createdAt),
    index("busabase_comments_operation_created_idx").on(base.operationId, base.createdAt),
    index("busabase_comments_commit_created_idx").on(base.commitId, base.createdAt),
    index("busabase_comments_node_created_idx").on(base.nodeId, base.createdAt),
    index("busabase_comments_task_created_idx").on(base.taskId, base.createdAt),
    // What somebody said in a space, and with its first column the talk of one
    // space: "waiting for you" asks for both, all day.
    index("busabase_comments_space_author_created_idx").on(
      base.spaceId,
      base.authorId,
      base.createdAt,
    ),
    uniqueIndex("busabase_comments_idempotency_unique")
      .on(base.spaceId, base.authorId, base.idempotencyKey)
      .where(sql`${base.idempotencyKey} is not null`),
  ],
);

/**
 * Structured `@` mentions carried by one comment.
 *
 * Replaces the old `busabase_comments.mentions_ai` boolean outright. That
 * column only ever said "this text contains the letters @ai" — not who was
 * meant, not where in the body — so it could not be converted into a row here
 * and was dropped rather than back-filled. Pre-migration comments keep their
 * body verbatim; `@ai` simply renders as ordinary text.
 *
 * `startOffset`/`endOffset` are UTF-16 code unit offsets into the comment body
 * — the same unit the composer's `<textarea>` selection API uses. Named with an
 * `_offset` suffix because `end` is a reserved word in SQL.
 *
 * No `spaceId` column: a mention has no identity apart from its comment, and
 * every read reaches it through `commentId`, which is already space-scoped.
 */
export const busabaseCommentMentions = pgTable(
  "busabase_comment_mentions",
  {
    id: text("id").primaryKey(),
    commentId: text("comment_id")
      .notNull()
      .references(() => busabaseComments.id, { onDelete: "cascade" }),
    targetType: busabaseCommentMentionTargetEnum("target_type").notNull(),
    /** Member/actor id, or launchable agent slug (`claude-acp`, `buda:<agentId>`). */
    targetId: text("target_id").notNull(),
    startOffset: integer("start_offset").notNull(),
    endOffset: integer("end_offset").notNull(),
    /**
     * Display name resolved server-side at write time. Agent rows snapshot the
     * catalog name so reading a thread never has to probe for agent binaries;
     * member rows re-resolve live and use this only as a fallback.
     */
    label: text("label"),
    dispatchStatus: busabaseCommentMentionDispatchEnum("dispatch_status")
      .notNull()
      .default("not_applicable"),
    sessionId: text("session_id"),
    error: text("error"),
    /**
     * Per-recipient read state for member rows — this is what makes the Inbox
     * mentions tab possible without a notifications table. Always null for
     * agent rows. A self-mention is written pre-stamped so it never inflates
     * your own unread count.
     */
    readAt: timestamp("read_at", { mode: "date" }),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    index("busabase_comment_mentions_comment_idx").on(base.commentId, base.startOffset),
    /**
     * Deliberately PARTIAL, agent rows only. Mentioning the same teammate twice
     * in one comment ("@Alice see the top — and @Alice the footer too") is
     * legitimate and each occurrence needs its own span row to render its own
     * chip. Multiple member rows are display data; multiple agent rows would be
     * duplicate invocations.
     */
    uniqueIndex("busabase_comment_mentions_agent_unique")
      .on(base.commentId, base.targetId)
      .where(sql`${base.targetType} = 'agent'`),
    /** The Inbox unread query: "unread member mentions addressed to me". */
    index("busabase_comment_mentions_recipient_unread_idx").on(
      base.targetType,
      base.targetId,
      base.readAt,
    ),
  ],
);

export const busabaseReviews = pgTable(
  "busabase_reviews",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    changeRequestId: text("change_request_id")
      .notNull()
      .references(() => busabaseChangeRequests.id, { onDelete: "cascade" }),
    reviewerId: text("reviewer_id").notNull(),
    verdict: busabaseReviewVerdictEnum("verdict").notNull(),
    reason: text("reason"),
    visibleOperationHeads: jsonb("visible_operation_heads")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    uniqueIndex("busabase_reviews_one_vote_per_change_request").on(
      base.changeRequestId,
      base.reviewerId,
    ),
    index("busabase_reviews_change_request_created_idx").on(base.changeRequestId, base.createdAt),
  ],
);

export const busabaseAuditEvents = pgTable(
  "busabase_audit_events",
  {
    id: text("id").primaryKey(),
    spaceId: spaceIdColumn(),
    action: text("action").notNull(),
    actorId: text("actor_id").notNull(),
    baseId: text("base_id").references(() => busabaseBases.id, { onDelete: "set null" }),
    recordId: text("record_id").references(() => busabaseRecords.id, { onDelete: "set null" }),
    changeRequestId: text("change_request_id").references(() => busabaseChangeRequests.id, {
      onDelete: "set null",
    }),
    operationId: text("operation_id").references(() => busabaseOperations.id, {
      onDelete: "set null",
    }),
    commitId: text("commit_id").references(() => busabaseCommits.id, { onDelete: "set null" }),
    /** What happened to a task. Read under the task's own access rule, not a node's. */
    taskId: text("task_id").references(() => busabaseTasks.id, { onDelete: "cascade" }),
    /**
     * The content itself was changed: who may open it, its settings, its website.
     * Its id is in `metadata.nodeId` too, for an event that outlives the row.
     */
    nodeId: text("node_id").references(() => busabaseNodes.id, { onDelete: "set null" }),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
  },
  (base) => [
    index("busabase_audit_events_space_created_id_idx").on(base.spaceId, base.createdAt, base.id),
    index("busabase_audit_events_action_created_idx").on(base.action, base.createdAt),
    index("busabase_audit_events_record_created_idx").on(base.recordId, base.createdAt),
    index("busabase_audit_events_base_created_idx").on(base.baseId, base.createdAt),
    index("busabase_audit_events_change_request_idx")
      .on(base.changeRequestId)
      .where(sql`${base.changeRequestId} is not null`),
    index("busabase_audit_events_task_created_idx")
      .on(base.taskId, base.createdAt)
      .where(sql`${base.taskId} is not null`),
    index("busabase_audit_events_node_created_idx")
      .on(base.nodeId, base.createdAt)
      .where(sql`${base.nodeId} is not null`),
  ],
);

export type NodePO = typeof busabaseNodes.$inferSelect;

/**
 * A node as every LIST read returns it: all columns except `agentPrompts`.
 *
 * `agentPrompts` is capped at 50 prompts x 8 KiB of body per locale, and a
 * sidebar load reads every node in the tree. Selecting it there would move that
 * much jsonb out of Postgres on every page load to serve a dialog that is
 * opened occasionally, so list queries name their columns (`nodeListColumns`)
 * instead of `select()`-ing the row.
 */
/**
 * `createdBy` is omitted alongside `agentPrompts` because the column list below
 * deliberately answers "does a sidebar load need this?" per column, and the
 * sidebar never renders an author. Search results DO show one, but they are
 * built from `logic/search.ts`'s own selects, not from this shape — so carrying
 * it here would add a column to every tree load for no reader.
 */
export type NodeListPO = Omit<
  NodePO,
  "agentPrompts" | "createdBy" | "defaultReviewerId" | "defaultReviewerTeamId"
>;

/**
 * The column list behind `NodeListPO` — pass to `db.select(nodeListColumns)`.
 *
 * Every column except `agentPrompts`. A new column added to the table above is
 * NOT added here automatically; that is deliberate, because the question "does
 * a sidebar load need this?" should be answered once per column rather than by
 * default. `NodeListPO` will not compile against `toNodeVO` if a column
 * `toNodeVO` reads goes missing here.
 */
export const nodeListColumns = {
  id: busabaseNodes.id,
  spaceId: busabaseNodes.spaceId,
  parentId: busabaseNodes.parentId,
  type: busabaseNodes.type,
  slug: busabaseNodes.slug,
  name: busabaseNodes.name,
  description: busabaseNodes.description,
  metadata: busabaseNodes.metadata,
  settings: busabaseNodes.settings,
  icon: busabaseNodes.icon,
  position: busabaseNodes.position,
  explicitVisibility: busabaseNodes.explicitVisibility,
  effectiveVisibility: busabaseNodes.effectiveVisibility,
  effectivePublicScope: busabaseNodes.effectivePublicScope,
  effectivePublicRequiresPassword: busabaseNodes.effectivePublicRequiresPassword,
  archivedAt: busabaseNodes.archivedAt,
  deletedAt: busabaseNodes.deletedAt,
  createdAt: busabaseNodes.createdAt,
  updatedAt: busabaseNodes.updatedAt,
} as const;
export type NodePrincipalPO = typeof busabaseNodePrincipals.$inferSelect;
export type FavoritePO = typeof busabaseFavorites.$inferSelect;
export type CommentPO = typeof busabaseComments.$inferSelect;
export type CommentMentionPO = typeof busabaseCommentMentions.$inferSelect;
export type CommitPO = typeof busabaseCommits.$inferSelect;
export type ChangeRequestPO = typeof busabaseChangeRequests.$inferSelect;
export type OperationPO = typeof busabaseOperations.$inferSelect;
export type ReviewPO = typeof busabaseReviews.$inferSelect;
export type AuditEventPO = typeof busabaseAuditEvents.$inferSelect;

export type { Attachment, InsertAttachment } from "open-domains/attachments/schema";
export const attachments = createAttachmentsTable({ indexFileNameTrgm: true });
export * from "../domains/agents/schema/agent-session-commands";
// External ACP agent sessions (Claude Code / Codex / remote Buda) and their
// transcript. Local-subprocess rows are the only durable record of a session;
// remote ones index state the agent itself still holds.
export * from "../domains/agents/schema/agent-session-events";
export * from "../domains/agents/schema/agent-sessions";
export * from "../domains/agents/schema/router-enrollments";
export * from "../domains/agents/schema/router-grants";
// Connect-via-ACPRouter enrollment flow: pending OAuth state, authorized
// grants, and the pending-enrollment/connection pair (one grant can enroll
// multiple machines, so these are not singleton tables).
export * from "../domains/agents/schema/router-oauth-states";
export * from "../domains/assets/schema/asset-text-search";
// Assets domain: Drive Grep Retrieval text slot (0..1 row per Asset).
export * from "../domains/assets/schema/asset-texts";
// Assets domain: the deduped Asset library + its where-used reverse index.
export * from "../domains/assets/schema/assets";
export * from "../domains/assets/schema/storage-cleanup-jobs";
// Base-domain tables, enum, and PO types live in the base domain; re-exported
// here so the db barrel stays the one import surface. Kernel CR tables FK into
// these via lazy refs (the import cycle resolves at runtime).
export * from "../domains/base/schema";
// Short-lived, revocable capability links shared by Cloud and Desktop.
export * from "../domains/embed-links/schema";
// Per-person folder focus ("folder mode") and the space's default folder.
export {
  busabaseFolderFocus,
  busabaseSpaceFolderFocusDefault,
} from "../domains/folder-focus/schema/folder-focus";
// Form-as-Node: a node bound to a Base; submissions become record-create CRs.
export * from "../domains/form/schema";
// What somebody wrote down for themselves. Belongs to no space.
export { busabasePersonalTasks } from "../domains/personal-tasks/schema/personal-tasks";
// Runtime white-label branding (OSS Settings → Branding, Premium system admin).
export * from "../domains/settings/schema/app-branding";
export { busabaseSpaceInstructions } from "../domains/space-instructions/schema/space-instructions";
// Which Doc/HTML node Home shows as the space's welcome page.
export { busabaseSpaceWelcome } from "../domains/space-welcome/schema/space-welcome";
// One person asking another for one thing.
export * from "../domains/tasks/schema/tasks";
// Vault-managed secrets and variables used by agents, MCP, and API tools.
export * from "../domains/vault/schema/vault-items";
export * from "../domains/webhook/schema/webhook-deliveries";
// Webhook automation: configurable rules (HTTP webhook / notify-agent /
// sandboxed function) dispatched on Busabase events, plus their delivery log.
export * from "../domains/webhook/schema/webhook-rules";
// Workflow runtime: durable runs (so a Wait survives a restart and any replica
// can resume it) and the event-trigger projection of saved event-mode graphs.
export * from "../domains/workflow/schema/workflow-runs";
export * from "../domains/workflow/schema/workflow-triggers";
