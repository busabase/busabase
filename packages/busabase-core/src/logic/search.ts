import "server-only";

import type {
  ChangeRequestVO,
  RecordVO,
  SearchResponseVO,
  SearchResultVO,
} from "busabase-contract/types";
import type { SQL, SQLWrapper } from "drizzle-orm";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  getTableColumns,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import { type PgColumn, union } from "drizzle-orm/pg-core";
import { iStringConcat, iStringParse, iStringSchema } from "openlib/i18n/i-string";
import { z } from "zod";
import { getContextSpaceId } from "../context";
import { type DbInstance, getDb } from "../db";
import {
  attachments,
  busabaseAssets,
  busabaseAssetTextSearch,
  busabaseAssetTextSearchChunks,
  busabaseAssetTexts,
  busabaseAssetUsages,
  busabaseBaseFields,
  busabaseBases,
  busabaseChangeRequests,
  busabaseFieldValues,
  busabaseNodeContentSearch,
  busabaseNodes,
  busabaseRecords,
} from "../db/schema";
import {
  ASSET_SEARCH_OVERLAP_CHARS,
  assetTextCoverageGap,
  healAssetTextProjections,
  incompleteTextAssetIds,
  matchAssetTextAssetIds,
  matchAssetTextAssetIdsInOrderPage,
  textWithoutSlotAssetIds,
} from "../domains/assets/logic/asset-text-search-logic";
import { isCurrentAssetUsage } from "../domains/assets/logic/asset-usage-slots";
import {
  fileIdentityText,
  fileRecencyWorkspace,
} from "../domains/assets/schema/file-identity-expression";
import { getPrimaryField } from "../domains/base/utils/primary-field";
import { OPEN_CHANGE_REQUEST_STATUSES } from "./change-request-status";
import { hydrateChangeRequest, hydrateRecord } from "./cr-lifecycle";
import { idInList } from "./id-in-list";
import {
  buildBaseVisibilityExists,
  buildNodeVisibilityCondition,
  buildNodeVisibilityExists,
} from "./node-acl";
import { collectSubtreeIds } from "./nodes";
import {
  answerMarginMs,
  HYDRATE_CHUNK_ROWS,
  MATCH_OVERRUN_MS,
  MIN_ANSWER_MS,
  MIN_HYDRATE_MS,
  MIN_RANK_MS,
  POST_MATCH_RESERVE_MS,
  planMatchBudgetMs,
  runWithin,
} from "./search-budget";
import {
  getSearchExecutionOutcome,
  type SearchExecution,
  withSearchExecution,
} from "./search-execution";
import { recordSearchRequest } from "./search-metrics";
import {
  findRecordMatches,
  type MatchGroup,
  type MatchProgress,
  type MatchRow,
  orderMatchGroups,
  rankRelevance,
  recordSearchWindowRows,
} from "./search-record-query";
import { healNodeProjections } from "./search-self-heal";
import { ensureReady } from "./seed";
import {
  containsText,
  fullTextLookup,
  hasTrigram,
  indexedContains,
  literalSearchPattern,
  scannedContains,
} from "./text-match";
import { toBaseVO } from "./vo";

// Mirrors `contract/schemas.ts`s SEARCH_SOURCES; `nodes` searches node CONTENT
// and is named to match grep's `nodes` source.
export const SEARCH_SOURCES = ["records", "files", "names", "nodes"] as const;
export type SearchSource = (typeof SEARCH_SOURCES)[number];

/**
 * Mirrors `contract/schemas.ts`'s `SEARCH_SORTS`. `relevance` is not a column:
 * it means "let each source keep the ranking it has", which for records is the
 * full-text `ts_rank` and for everything else is most-recently-updated first.
 * That is what every caller got before this parameter existed, which is why it
 * is the default.
 */
export const SEARCH_SORTS = [
  "relevance",
  "updated_desc",
  "updated_asc",
  "created_desc",
  "created_asc",
] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];

// Schema defined locally to avoid circular deps with store.ts
export const searchInputSchema = z.object({
  query: z.string().default(""),
  mode: z.enum(["quick", "full"]).optional().default("full"),
  surface: z.enum(["quick", "advanced"]).optional(),
  limit: z.number().int().min(1).max(100).optional().default(20),
  offset: z.number().int().min(0).optional().default(0),
  /**
   * Restrict which content this call searches — "records" (the field-value
   * ranking query + their originating ChangeRequests), "files" (Drive/Skill
   * asset content), "names" (Base/field name matches). Omitted/undefined
   * means all three, matching every caller before this parameter existed.
   * `search()` has no way to skip the expensive records-ranking query
   * otherwise — it always ran regardless of what content type a caller
   * actually cared about.
   *
   * A GET query param that occurs exactly once (`?sources=records`) arrives
   * as a bare string, not a 1-element array — only a REPEATED occurrence
   * (`?sources=records&sources=files`) becomes an array. Accept both shapes
   * and normalize to an array.
   */
  sources: z
    .union([z.array(z.enum(SEARCH_SOURCES)), z.enum(SEARCH_SOURCES)])
    .transform((value) => (Array.isArray(value) ? value : [value]))
    .optional(),
  sort: z.enum(SEARCH_SORTS).optional().default("relevance"),
  updatedAfter: z.string().optional(),
  updatedBefore: z.string().optional(),
  inNodeId: z.string().optional(),
  createdBy: z.string().optional(),
});

/**
 * The ORDER BY for one source, given its own created/updated columns.
 *
 * Each source is ordered by the SAME column the caller asked for, so a mixed
 * result set is actually comparable — sorting records by rank while sorting
 * files by mtime would produce a list whose order means nothing.
 */
const orderForSort = (
  sort: SearchSort,
  columns: { createdAt: PgColumn; updatedAt: PgColumn },
  // `PgColumn`, not `AnyColumn`: drizzle's `orderBy` rejects the wider type,
  // and widening it here only moves the error to the call site.
  relevanceFallback: SQL | PgColumn,
): SQL | PgColumn => {
  switch (sort) {
    case "updated_desc":
      return desc(columns.updatedAt);
    case "updated_asc":
      return asc(columns.updatedAt);
    case "created_desc":
      return desc(columns.createdAt);
    case "created_asc":
      return asc(columns.createdAt);
    default:
      return relevanceFallback;
  }
};

/**
 * A result paired with the value its own source was ORDERED BY.
 *
 * Every source already applies `orderForSort` in SQL, so each arrives
 * internally correct — but they are then concatenated, and concatenation order
 * (records, then Bases, then files, then node content) silently outranks the
 * order the caller asked for. Verified against a real server before this
 * existed: with `sort=updated_desc`, the newest document in the workspace came
 * back BELOW records an entire minute older, because records are concatenated
 * first. The list was sorted four times and ordered once.
 *
 * The key rides alongside the VO rather than being added to it: which column it
 * holds depends on the sort of this one call (`createdAt` for the `created_*`
 * orders, `updatedAt` otherwise), so it is a fact about the query, not a
 * property of the result.
 */
interface SortableResult {
  result: SearchResultVO;
  sortKey: string | null;
}

const sortKeyFor = (
  sort: SearchSort,
  timestamps: { createdAt: string | null; updatedAt: string | null },
) =>
  sort === "created_desc" || sort === "created_asc" ? timestamps.createdAt : timestamps.updatedAt;

/**
 * Flatten the per-source groups into the single list the caller sees.
 *
 * `relevance` deliberately keeps concatenation order: each source ranks by its
 * own notion of relevance (full-text rank for records, recency for everything
 * else), and those scores are not comparable across sources, so interleaving
 * them would invent a precision that isn't there. The four explicit orders DO
 * name one shared column, and those are the ones that get merged.
 */
const mergeBySort = (groups: SortableResult[][], sort: SearchSort): SearchResultVO[] => {
  const merged = groups.flat();
  if (sort === "relevance") return merged.map((entry) => entry.result);

  const ascending = sort === "updated_asc" || sort === "created_asc";
  const timeOf = (entry: SortableResult) => {
    if (entry.sortKey === null) return null;
    const parsed = Date.parse(entry.sortKey);
    return Number.isNaN(parsed) ? null : parsed;
  };

  return (
    merged
      // Decorated with the original index so ties stay STABLE — two rows sharing
      // a timestamp (a bulk import; a change request and the records it wrote)
      // must not swap places between two identical requests, or paging through
      // them would skip and repeat rows.
      .map((entry, index) => ({ entry, index, time: timeOf(entry) }))
      .sort((a, b) => {
        // A row whose sort column is null cannot be placed in time. Park it
        // after everything that can be, in arrival order, rather than letting
        // `null` read as "the beginning of time" and head an ascending list.
        if (a.time === null || b.time === null) {
          if (a.time === b.time) return a.index - b.index;
          return a.time === null ? 1 : -1;
        }
        if (a.time === b.time) return a.index - b.index;
        return ascending ? a.time - b.time : b.time - a.time;
      })
      .map(({ entry }) => entry.result)
  );
};

/**
 * The narrowing a caller asked for, passed as one object rather than four
 * positional arguments — every source needs the same set, and a four-argument
 * tail is exactly where a future edit swaps two of them silently.
 */
export interface SearchNarrowing {
  sort: SearchSort;
  updatedAfter?: string;
  updatedBefore?: string;
  /** Already resolved to concrete ids; `undefined` means no restriction. */
  subtreeIds?: string[];
  /** Actor id, not a user id — agents and API keys create things too. */
  createdBy?: string;
}

/**
 * Creator predicate over whichever column a source exposes.
 *
 * A NULL `created_by` never matches. `eq` already gives that (NULL = x is NULL,
 * not true), and it is the behavior we want spelled out: a node whose creating
 * commit is gone cannot tell who made it, and must not be attributed to the
 * person being filtered for.
 */
const createdByCondition = (column: PgColumn, narrow: { createdBy?: string }) =>
  narrow.createdBy ? eq(column, narrow.createdBy) : undefined;

/**
 * Inclusive date-range predicate over whichever timestamp column a source
 * exposes. Both bounds optional; `undefined` when neither is set so callers can
 * drop it straight into `and(...)`.
 */
const dateRangeCondition = (
  column: PgColumn,
  input: { updatedAfter?: string; updatedBefore?: string },
) => {
  const parts: (SQL | undefined)[] = [];
  if (input.updatedAfter) parts.push(gte(column, new Date(input.updatedAfter)));
  if (input.updatedBefore) parts.push(lte(column, new Date(input.updatedBefore)));
  return parts.length > 0 ? and(...parts) : undefined;
};

export const recordPrimaryText = (record: RecordVO): string => {
  const primarySlug = getPrimaryField(record.base)?.slug;
  return (primarySlug ? String(record.headCommit.payload[primarySlug] ?? "") : "") || record.id;
};

const toSearchText = (fields: Record<string, unknown>) =>
  Object.entries(fields)
    .map(
      ([fieldSlug, value]) =>
        `${fieldSlug} ${typeof value === "string" ? value : JSON.stringify(value)}`,
    )
    .join(" ");

// Commit `fields.name` may be an iString record (field CRs) — resolve it to a
// display string instead of String()-ing an object into "[object Object]".
const searchTitleText = (value: unknown): string => {
  const parsed = iStringSchema.safeParse(value);
  return parsed.success ? iStringParse(parsed.data) : String(value);
};

const toRecordSearchResult = (record: RecordVO): SearchResultVO => ({
  id: record.id,
  kind: "record",
  title: recordPrimaryText(record),
  body: String(record.headCommit.payload.body ?? record.headCommit.payload.description ?? ""),
  eyebrow: `${record.base.name} · canonical record`,
  href: `/base/${record.base.slug}/${record.id}`,
  updatedAt: record.updatedAt,
  createdBy: record.createdBy,
});

const toChangeRequestSearchResult = (changeRequest: ChangeRequestVO): SearchResultVO => ({
  id: changeRequest.id,
  kind: "change_request",
  title:
    changeRequest.operationCount > 1
      ? `${changeRequest.operationCount} operation changeRequest`
      : searchTitleText(
          changeRequest.primaryOperation?.headCommit.payload.title ??
            changeRequest.primaryOperation?.headCommit.payload.name ??
            changeRequest.id,
        ),
  body: changeRequest.operations
    .map((operation) => toSearchText(operation.headCommit.payload))
    .join(" "),
  eyebrow: `${changeRequest.base?.name ?? changeRequest.node?.name ?? "Node tree"} · ${changeRequest.status}`,
  href: `/inbox/${changeRequest.id}`,
  updatedAt: changeRequest.updatedAt,
  // A change request's author is its SUBMITTER — the same identity the
  // `createdBy` filter matches it on.
  createdBy: changeRequest.submittedBy,
});

const toBaseSearchResult = (
  base: ReturnType<typeof toBaseVO>,
  nodeCreatedBy: string | null,
): SearchResultVO => ({
  id: base.id,
  kind: "base",
  title: base.name,
  // Index every locale of each field name so search hits any translation.
  body: `${base.description} ${base.fields.map((field) => `${iStringConcat(field.name)} ${field.slug}`).join(" ")}`,
  eyebrow: `${base.fields.length} fields · ${base.slug}`,
  href: `/base/${base.slug}`,
  updatedAt: base.createdAt,
  // From the owning node, which is where a Base's creator lives — the Base row
  // has no creator column of its own.
  createdBy: nodeCreatedBy,
});

const fileResultHref = (nodeType: string, nodeSlug: string) => {
  if (nodeType === "drive") return `/drive/${nodeSlug}`;
  if (nodeType === "skill") return `/skill/${nodeSlug}`;
  if (nodeType === "file") return `/file/${nodeSlug}`;
  if (nodeType === "doc") return `/doc/${nodeSlug}`;
  if (nodeType === "base") return `/base/${nodeSlug}`;
  return `/${nodeType}/${nodeSlug}`;
};

/**
 * Node CONTENT search — the human counterpart to grep's `nodes` source.
 *
 * Reads the `busabase_node_content_search` projection, which holds exactly the
 * text grep scans (same `NODE_CONTENT_ADAPTERS` extraction), truncated to
 * `VALUE_TEXT_INDEX_LIMIT`. See `content/spec/node-content-search.md`.
 */
const NODE_SNIPPET_RADIUS = 60;
/** How long a search waits for the backfill it started; the rest finishes behind it. */
const QUICK_SELF_HEAL_WAIT_MS = 300;
const FULL_SELF_HEAL_WAIT_MS = 1_000;

/** A snippet centred on the match, so the user can tell near-identical docs apart (spec S1). */
const buildNodeSnippet = (content: string, query: string): string => {
  const at = content.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0)
    return content
      .slice(0, NODE_SNIPPET_RADIUS * 2)
      .replace(/\s+/g, " ")
      .trim();
  const start = Math.max(0, at - NODE_SNIPPET_RADIUS);
  const end = Math.min(content.length, at + query.length + NODE_SNIPPET_RADIUS);
  const core = content.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${core}${end < content.length ? "…" : ""}`;
};

const NODE_KIND_LABEL: Record<string, string> = {
  doc: "Doc",
  html: "Page",
  whiteboard: "Whiteboard",
  workflow: "Workflow",
};

/** Pages a space may have for all of them to be read; about 40 µs each, half of what an index match costs. */
const OWN_PAGES_READ = 500;

const hasManyPages = async (db: DbInstance, spaceId: string): Promise<boolean> => {
  const [beyond] = await db
    .select({ nodeId: busabaseNodeContentSearch.nodeId })
    .from(busabaseNodeContentSearch)
    .where(eq(busabaseNodeContentSearch.spaceId, spaceId))
    .limit(1)
    .offset(OWN_PAGES_READ);
  return beyond !== undefined;
};

/**
 * Pages whose text matches; the caller limits them to its space. Parsing every
 * page of a space into words for full text took 1.4 s for 1,800 pages, whatever
 * the query, so that is a lookup of its own, asked only for a query of several
 * words. The substring test (which carries CJK search) reads the space's pages,
 * or asks the trigram index when there are many and the query has trigrams.
 */
const matchingNodeIds = (db: DbInstance, spaceId: string, query: string, manyPages: boolean) => {
  const { contentText, nodeId } = busabaseNodeContentSearch;
  const pages = (match: SQL | undefined) =>
    db.select({ nodeId }).from(busabaseNodeContentSearch).where(match);
  const substring = pages(
    manyPages && hasTrigram(query)
      ? indexedContains(contentText, query)
      : and(eq(busabaseNodeContentSearch.spaceId, spaceId), scannedContains(contentText, query)),
  );
  const fullText = fullTextLookup(contentText, query);
  return fullText ? union(substring, pages(fullText)) : substring;
};

/**
 * Search node content. Node ACL is applied INSIDE this query, never after —
 * post-filtering would both over-count `hasMore` and let a caller infer that
 * hidden nodes exist (spec D4).
 */
const searchNodeContent = async (
  db: DbInstance,
  spaceId: string,
  query: string,
  limit: number,
  narrow: SearchNarrowing,
  mode: "quick" | "full",
  execution: SearchExecution,
): Promise<{ results: SortableResult[]; truncated: boolean }> => {
  const indexComplete = await healNodeProjections(
    db,
    spaceId,
    mode === "quick" ? QUICK_SELF_HEAL_WAIT_MS : FULL_SELF_HEAL_WAIT_MS,
  );
  await execution.beforeQuery();
  // One budgeted scope for both statements: the matches and the truncation
  // probe below. Separate scopes would each pay BEGIN + set_config + COMMIT.
  const { rows, truncatedInScope } = await execution.query(async (queryDb, renewTimeout) => {
    // The planner prices a page's text as if it were stored in the row, and so
    // would read every page of every space rather than ask either index.
    await queryDb.execute(sql`select set_config('enable_seqscan', 'off', true)`);
    const matching = matchingNodeIds(queryDb, spaceId, query, await hasManyPages(queryDb, spaceId));
    const rows = await queryDb
      .select({
        nodeId: busabaseNodeContentSearch.nodeId,
        nodeType: busabaseNodeContentSearch.nodeType,
        contentText: busabaseNodeContentSearch.contentText,
        truncated: busabaseNodeContentSearch.truncated,
        name: busabaseNodes.name,
        slug: busabaseNodes.slug,
        createdAt: busabaseNodes.createdAt,
        updatedAt: busabaseNodes.updatedAt,
        createdBy: busabaseNodes.createdBy,
      })
      .from(busabaseNodeContentSearch)
      .innerJoin(busabaseNodes, eq(busabaseNodeContentSearch.nodeId, busabaseNodes.id))
      .where(
        and(
          eq(busabaseNodeContentSearch.spaceId, spaceId),
          isNull(busabaseNodes.archivedAt),
          buildNodeVisibilityCondition(db),
          dateRangeCondition(busabaseNodes.updatedAt, narrow),
          createdByCondition(busabaseNodes.createdBy, narrow),
          narrow.subtreeIds ? idInList(busabaseNodes.id, narrow.subtreeIds) : undefined,
          inArray(busabaseNodeContentSearch.nodeId, matching),
        ),
      )
      .orderBy(
        orderForSort(
          narrow.sort,
          { createdAt: busabaseNodes.createdAt, updatedAt: busabaseNodes.updatedAt },
          desc(busabaseNodes.updatedAt),
        ),
      )
      .limit(limit);

    // Whether the ANSWER may be incomplete — deliberately NOT derived from the
    // matched rows. The case this exists for is precisely the one with zero
    // matches: a phrase living past the cap of some in-scope document produces no
    // hits at all, so asking the hits whether anything was truncated always says
    // "no" exactly when the user most needs to be told otherwise.
    await renewTimeout();
    const [truncatedInScope] = await queryDb
      .select({ nodeId: busabaseNodeContentSearch.nodeId })
      .from(busabaseNodeContentSearch)
      .innerJoin(busabaseNodes, eq(busabaseNodeContentSearch.nodeId, busabaseNodes.id))
      .where(
        and(
          eq(busabaseNodeContentSearch.spaceId, spaceId),
          eq(busabaseNodeContentSearch.truncated, true),
          isNull(busabaseNodes.archivedAt),
          buildNodeVisibilityCondition(db),
        ),
      )
      .limit(1);
    return { rows, truncatedInScope };
  });

  return {
    results: rows.map((row) => ({
      result: {
        id: row.nodeId,
        kind: "node" as const,
        title: row.name,
        body: buildNodeSnippet(row.contentText ?? "", query),
        eyebrow: NODE_KIND_LABEL[row.nodeType] ?? row.nodeType,
        href: fileResultHref(row.nodeType, row.slug),
        updatedAt: row.updatedAt?.toISOString() ?? null,
        createdBy: row.createdBy ?? null,
      },
      sortKey: sortKeyFor(narrow.sort, {
        createdAt: row.createdAt?.toISOString() ?? null,
        updatedAt: row.updatedAt?.toISOString() ?? null,
      }),
    })),
    truncated: truncatedInScope !== undefined || !indexComplete,
  };
};

/** Shared select shape both phases below query — kept in one place so they can never drift. */
const assetUsageRowSelection = () => ({
  assetId: busabaseAssets.id,
  assetName: busabaseAssets.name,
  contentKind: busabaseAssets.contentKind,
  fileName: attachments.fileName,
  usageMetadata: busabaseAssetUsages.metadata,
  usagePath: busabaseAssetUsages.path,
  ownerType: busabaseAssetUsages.ownerType,
  recordId: busabaseAssetUsages.recordId,
  fieldSlug: busabaseAssetUsages.fieldSlug,
  blockId: busabaseAssetUsages.blockId,
  createdAt: busabaseAssetUsages.createdAt,
  updatedAt: busabaseAssetUsages.updatedAt,
  assetCreatedBy: busabaseAssets.createdBy,
  nodeId: busabaseNodes.id,
  nodeName: busabaseNodes.name,
  nodeDescription: busabaseNodes.description,
  nodeSlug: busabaseNodes.slug,
  nodeType: busabaseNodes.type,
});

type AssetUsageRow = Awaited<ReturnType<typeof queryAssetUsageRows>>[number];

/**
 * The usage rows this caller may see under these filters, as a condition over
 * a usage and its asset, attachment and node. Shared by the result rows and
 * the in-order text match, so both agree on what the page holds.
 */
const assetUsageScope = (db: DbInstance, spaceId: string, narrow: SearchNarrowing) =>
  and(
    eq(busabaseNodes.spaceId, spaceId),
    eq(busabaseAssetUsages.spaceId, spaceId),
    isNull(busabaseNodes.archivedAt),
    buildNodeVisibilityCondition(db),
    dateRangeCondition(busabaseAssetUsages.updatedAt, narrow),
    // The ASSET's creator: whoever uploaded the file. An asset-usage row is
    // created by whoever attached it, which is a different question.
    createdByCondition(busabaseAssets.createdBy, narrow),
    narrow.subtreeIds ? idInList(busabaseAssetUsages.nodeId, narrow.subtreeIds) : undefined,
    // A File node's replaced versions stay mounted (for access and purge), but
    // a search hit is "where this file is now" — never once per old version.
    isCurrentAssetUsage(),
  );

/** The usage column and direction `queryAssetUsageRows` orders by; relevance means newest first. */
const assetUsageOrder = (
  sort: SearchSort,
): { column: "createdAt" | "updatedAt"; ascending: boolean } => ({
  column: sort === "created_desc" || sort === "created_asc" ? "createdAt" : "updatedAt",
  ascending: sort === "updated_asc" || sort === "created_asc",
});

const queryAssetUsageRows = (
  db: DbInstance,
  spaceId: string,
  extraCondition: ReturnType<typeof and> | undefined,
  limitRows: number,
  narrow: SearchNarrowing,
  contentSnippet?: SQL<string>,
) =>
  db
    .select({ ...assetUsageRowSelection(), contentSnippet: contentSnippet ?? sql<string>`''` })
    .from(busabaseAssetUsages)
    .innerJoin(busabaseAssets, eq(busabaseAssetUsages.assetId, busabaseAssets.id))
    .innerJoin(attachments, eq(busabaseAssets.attachmentId, attachments.id))
    .innerJoin(busabaseNodes, eq(busabaseAssetUsages.nodeId, busabaseNodes.id))
    .where(and(assetUsageScope(db, spaceId, narrow), extraCondition))
    .orderBy(
      orderForSort(
        narrow.sort,
        { createdAt: busabaseAssetUsages.createdAt, updatedAt: busabaseAssetUsages.updatedAt },
        desc(busabaseAssetUsages.updatedAt),
      ),
      // Same tie order as every candidate branch in `queryFileIdentityRows`.
      desc(busabaseAssetUsages.id),
    )
    .limit(limitRows);

const usageDisplayName = sql<string>`${busabaseAssetUsages.metadata}->>'displayName'`;
const fileHolderTypes = sql`${busabaseNodes.type} in ('file', 'drive')`;

const fileIdentityConditions = (query: string) => {
  const contains = (column: SQLWrapper) => containsText(column, query);
  return {
    asset: contains(busabaseAssets.name),
    attachment: contains(attachments.fileName),
    usage: or(contains(usageDisplayName), contains(busabaseAssetUsages.path)),
    // A file or Drive's identity describes the documents it holds. A Skill or
    // AirApp's name would also match all of its unrelated scaffold files.
    holder: and(
      fileHolderTypes,
      or(
        contains(busabaseNodes.name),
        contains(busabaseNodes.description),
        contains(busabaseNodes.slug),
      ),
    ),
  };
};

const FILE_RECENCY_WINDOW = 128;
/** Matches in one field past which a term is common, and its files are read in page order. */
const COMMON_NAME_MATCHES = 2_000;
/** Files read by the first step of that walk, and by each later one. */
const NAME_WALK_FIRST_PAGE = 1_024;
const NAME_WALK_PAGE = 4_096;

/**
 * Whether so many file names match that collecting them all would cost more
 * than reading files in the page's order until the page is full. Stops
 * counting at the threshold.
 */
const isCommonFileName = async (
  db: DbInstance,
  spaceId: string,
  query: string,
): Promise<boolean> => {
  const assets = await db
    .select({ one: sql`1` })
    .from(busabaseAssets)
    .where(and(eq(busabaseAssets.spaceId, spaceId), containsText(busabaseAssets.name, query)))
    .limit(1)
    .offset(COMMON_NAME_MATCHES - 1);
  // Without an index each probe may read the whole space, and usages mostly
  // repeat the asset's name.
  if (assets.length > 0 || !hasTrigram(query)) return assets.length > 0;
  const usages = await db
    .select({ one: sql`1` })
    .from(busabaseAssetUsages)
    .where(
      and(
        eq(busabaseAssetUsages.spaceId, spaceId),
        // Exactly the indexed expression: 1 ms, against 1.4 s for its fields.
        indexedContains(fileIdentityText(busabaseAssetUsages.path, usageDisplayName), query),
      ),
    )
    .limit(1)
    .offset(COMMON_NAME_MATCHES - 1);
  return usages.length > 0;
};

/**
 * The page's files whose name, path or holder matches.
 *
 * Never one query with an OR across the four tables: no index serves that, so a
 * term matching few files joined and compared every usage in the space. In a
 * space with 148k mounted files that alone outlived the statement timeout, for
 * any term, and took the content matches down with it (2026-12-24).
 */
const queryFileIdentityRows = async (
  db: DbInstance,
  spaceId: string,
  query: string,
  limit: number,
  narrow: SearchNarrowing,
  renewTimeout: () => Promise<void>,
  snippet: SQL<string> | undefined,
  /**
   * Receives rows already read, which still stand if a later statement times
   * out, and whether the term is common.
   */
  progress: { rows: AssetUsageRow[]; common: boolean },
) => {
  const conditions = fileIdentityConditions(query);
  const identity = or(...Object.values(conditions));
  const order = assetUsageOrder(narrow.sort);
  const direction = order.ascending ? asc : desc;

  // For common terms, a prefix of the exact sort order often fills the page
  // with only a few joins. An incomplete prefix cannot answer the query.
  if (order.column === "updatedAt" && !order.ascending && limit <= FILE_RECENCY_WINDOW) {
    const recentUsages = db
      .select({ id: busabaseAssetUsages.id })
      .from(busabaseAssetUsages)
      .where(eq(fileRecencyWorkspace(busabaseAssetUsages.spaceId), spaceId))
      .orderBy(desc(busabaseAssetUsages.updatedAt), desc(busabaseAssetUsages.id))
      .limit(FILE_RECENCY_WINDOW);
    const rows = await queryAssetUsageRows(
      db,
      spaceId,
      and(inArray(busabaseAssetUsages.id, recentUsages), identity),
      limit,
      narrow,
      snippet,
    );
    if (rows.length === limit) return rows;
    progress.rows = rows;
    await renewTimeout();
  }

  // A term in thousands of names: the union below would collect and sort every
  // match to keep one page (3 s for 30,000 of 150,000 files), while the page is
  // full after a few thousand files read in order. Not for a folder or creator,
  // whose files may all be far down that order.
  if (!narrow.subtreeIds && !narrow.createdBy && (await isCommonFileName(db, spaceId, query))) {
    progress.common = true;
    const found: AssetUsageRow[] = [];
    let offset = 0;
    for (let size = NAME_WALK_FIRST_PAGE; ; size = NAME_WALK_PAGE) {
      await renewTimeout();
      const page = await db
        .select({ id: busabaseAssetUsages.id })
        .from(busabaseAssetUsages)
        .where(
          and(
            eq(fileRecencyWorkspace(busabaseAssetUsages.spaceId), spaceId),
            dateRangeCondition(busabaseAssetUsages.updatedAt, narrow),
          ),
        )
        .orderBy(direction(busabaseAssetUsages[order.column]), desc(busabaseAssetUsages.id))
        .offset(offset)
        .limit(size);
      await renewTimeout();
      // Ids, not a subquery: without table statistics the planner reran the
      // page for every joined row and timed out on 3,600 files.
      const ids = sql.param(page.map((row) => row.id));
      const rows = await queryAssetUsageRows(
        db,
        spaceId,
        and(sql`${busabaseAssetUsages.id} = any(${ids}::text[])`, identity),
        limit - found.length,
        narrow,
        snippet,
      );
      found.push(...rows);
      progress.rows = found;
      if (found.length >= limit || page.length < size) return found;
      offset += size;
    }
  }

  if (!hasTrigram(query)) {
    await renewTimeout();
    return queryAssetUsageRows(db, spaceId, identity, limit, narrow, snippet);
  }
  await renewTimeout();

  // Match each source table independently so each branch can use its own
  // index. Recheck the individual fields so joined text cannot create a match
  // across field boundaries. Apply the full scope before each branch's limit.
  const scope = assetUsageScope(db, spaceId, narrow);
  const branch = (key: PgColumn, localMatches: SQLWrapper) =>
    db
      .select({ id: busabaseAssetUsages.id, rank: busabaseAssetUsages[order.column] })
      .from(busabaseAssetUsages)
      .innerJoin(busabaseAssets, eq(busabaseAssetUsages.assetId, busabaseAssets.id))
      .innerJoin(attachments, eq(busabaseAssets.attachmentId, attachments.id))
      .innerJoin(busabaseNodes, eq(busabaseAssetUsages.nodeId, busabaseNodes.id))
      .innerJoin(
        sql`(with ids as materialized (${localMatches}) select id from ids) as matches`,
        sql`${key} = matches.id`,
      )
      .where(scope)
      .orderBy(direction(busabaseAssetUsages[order.column]), desc(busabaseAssetUsages.id))
      .limit(limit);
  const candidates = union(
    branch(
      busabaseAssets.id,
      db.select({ id: busabaseAssets.id }).from(busabaseAssets).where(conditions.asset),
    ),
    branch(
      attachments.id,
      db.select({ id: attachments.id }).from(attachments).where(conditions.attachment),
    ),
    branch(
      busabaseAssetUsages.id,
      db
        .select({ id: busabaseAssetUsages.id })
        .from(busabaseAssetUsages)
        .where(
          and(
            eq(busabaseAssetUsages.spaceId, spaceId),
            conditions.usage,
            indexedContains(fileIdentityText(busabaseAssetUsages.path, usageDisplayName), query),
          ),
        ),
    ),
    branch(
      busabaseNodes.id,
      db
        .select({ id: busabaseNodes.id })
        .from(busabaseNodes)
        .where(
          and(
            eq(busabaseNodes.spaceId, spaceId),
            isNull(busabaseNodes.archivedAt),
            conditions.holder,
            indexedContains(
              fileIdentityText(busabaseNodes.name, busabaseNodes.description, busabaseNodes.slug),
              query,
            ),
          ),
        ),
    ),
  ).as("file_identity_candidates");
  // The union deduplicates usage IDs, including hits in several fields. A
  // row below the top N of its own branch cannot reach the combined top N.
  const page = db
    .select({ id: candidates.id })
    .from(candidates)
    .orderBy(direction(candidates.rank), desc(candidates.id))
    .limit(limit);
  return queryAssetUsageRows(
    db,
    spaceId,
    inArray(busabaseAssetUsages.id, page),
    limit,
    narrow,
    snippet,
  );
};

const rowResultKey = (row: AssetUsageRow): string =>
  `${row.assetId}:${row.nodeId}:${row.usagePath}:${row.recordId}:${row.fieldSlug}:${row.blockId}`;

/**
 * `toFileSearchResult` plus the key the global merge sorts on. The asset
 * USAGE's timestamps, not the asset's: a file's search result is the usage —
 * the same asset attached to two records is two results — and the usage is also
 * what `queryAssetUsageRows` filters and orders by.
 */
const toSortableFileResult = (
  row: AssetUsageRow,
  body: string,
  sort: SearchSort,
): SortableResult => ({
  result: toFileSearchResult(row, body),
  sortKey: sortKeyFor(sort, {
    createdAt: row.createdAt?.toISOString() ?? null,
    updatedAt: row.updatedAt?.toISOString() ?? null,
  }),
});

const toFileSearchResult = (row: AssetUsageRow, body: string): SearchResultVO => {
  const displayName =
    typeof row.usageMetadata.displayName === "string" ? row.usageMetadata.displayName : null;
  return {
    id: rowResultKey(row),
    kind: "file",
    title: displayName
      ? displayName
      : row.usagePath
        ? row.usagePath.split("/").at(-1) || row.assetName
        : row.assetName,
    body: body.slice(0, 280),
    eyebrow: `${row.nodeName} · ${row.ownerType}`,
    href: fileResultHref(row.nodeType, row.nodeSlug),
    updatedAt: row.updatedAt.toISOString(),
    createdBy: row.assetCreatedBy ?? null,
  };
};

/** Current-version projections only: stale/none/overwritten slots never match. */
const currentAssetProjectionCondition = () =>
  and(
    eq(busabaseAssetTextSearch.assetId, busabaseAssetTexts.assetId),
    eq(busabaseAssetTextSearch.textStorageKey, busabaseAssetTexts.textStorageKey),
    eq(busabaseAssetTexts.status, "present"),
  );

/**
 * The first lines of the matching chunk of this asset's CURRENT text, or null.
 * Evaluated per returned row, never per candidate.
 */
const matchedChunkSnippet = (queryDb: DbInstance, spaceId: string, query: string) =>
  sql<string>`(${queryDb
    .select({ text: busabaseAssetTextSearchChunks.contentText })
    .from(busabaseAssetTextSearchChunks)
    .innerJoin(
      busabaseAssetTextSearch,
      eq(busabaseAssetTextSearch.assetId, busabaseAssetTextSearchChunks.assetId),
    )
    .innerJoin(busabaseAssetTexts, currentAssetProjectionCondition())
    .where(
      and(
        eq(busabaseAssetTextSearch.spaceId, spaceId),
        eq(busabaseAssetTextSearchChunks.assetId, busabaseAssets.id),
        scannedContains(busabaseAssetTextSearchChunks.contentText, query),
      ),
    )
    .orderBy(asc(busabaseAssetTextSearchChunks.chunkIndex))
    .limit(1)})`;

/** One text match statement gets at most this much of the request. */
const CONTENT_MATCH_STATEMENT_MS = 1_500;
/** Left after the text match, to read the files it found and answer. */
const CONTENT_MATCH_RESERVE_MS = 1_000;
/** Left after the file-name lookup when text is searched too, so neither can starve the other. */
const NAME_LOOKUP_RESERVE_MS = 2_500;
/** Left after the file-name lookup and the coverage check, so running out there still answers. */
const FILE_ANSWER_RESERVE_MS = 500;
/** Below this, the in-order match would rarely finish; keep the first match's answer. */
const CONTENT_MATCH_IN_ORDER_MIN_MS = 300;
/** The first text match, through the index: enough for any word the index answers well. */
const CONTENT_LOOKUP_MS = 250;
/**
 * Files whose text the first step of the in-order match reads. Few, so that a
 * slow database still has a finished step to answer from; each later one reads
 * four times as many, because every step ranks all the files again, which costs
 * as much as reading the text of 1,000.
 */
const CONTENT_WALK_FIRST_PAGE = 32;

/**
 * Whether the caller can see a file whose text is only partly searchable.
 * Asked of the small tables first: a space with none (the usual case once
 * indexed) answers without touching its usage rows.
 */
const visibleUnindexedText = async (
  queryDb: DbInstance,
  spaceId: string,
  narrow: SearchNarrowing,
  renewTimeout: () => Promise<void>,
): Promise<boolean> => {
  const gap = await assetTextCoverageGap(queryDb, spaceId, renewTimeout);
  if (!gap.incompleteText && !gap.textWithoutSlot) return false;
  await renewTimeout();
  const [row] = await queryAssetUsageRows(
    queryDb,
    spaceId,
    or(
      gap.incompleteText
        ? inArray(busabaseAssets.id, incompleteTextAssetIds(queryDb, spaceId))
        : undefined,
      gap.textWithoutSlot
        ? inArray(busabaseAssets.id, textWithoutSlotAssetIds(queryDb, spaceId))
        : undefined,
    ),
    1,
    narrow,
  );
  return row !== undefined;
};

const searchAssetBackedFiles = async (
  query: string,
  limit: number,
  narrow: SearchNarrowing,
  scanContent: boolean,
  execution: SearchExecution,
): Promise<{ results: SortableResult[]; truncated: boolean; timedOut: boolean }> => {
  const db = await getDb();
  const spaceId = getContextSpaceId();
  // A legacy corpus is warmed independently of the query. Waiting is bounded;
  // the coverage check below applies the caller's exact ACL and scope.
  if (scanContent) await healAssetTextProjections(db, spaceId, { waitMs: 300 });
  await execution.beforeQuery();

  let timedOut = false;
  // Each step below is its own statement scope. One that runs out of time costs
  // only its own rows: what the others found is still the answer, disclosed as
  // incomplete.
  const orIncomplete = async <T>(step: Promise<T>, fallback: T): Promise<T> => {
    try {
      return await step;
    } catch (error) {
      if (getSearchExecutionOutcome(error) !== "timeout") throw error;
      timedOut = true;
      return fallback;
    }
  };
  const snippetFor = (queryDb: DbInstance) =>
    scanContent ? matchedChunkSnippet(queryDb, spaceId, query) : undefined;
  // Names first: they answer in a fraction of the request, and a text match may
  // use up whatever it is given. Behind it, a common word's names had no time
  // left and the search failed with thousands of matches (2026-12-24).
  const identityProgress: { rows: AssetUsageRow[]; common: boolean } = {
    rows: [],
    common: false,
  };
  // At most half of what is left, so a shorter configured request still looks
  // names up.
  const nameReserveMs = scanContent
    ? Math.max(
        FILE_ANSWER_RESERVE_MS,
        Math.min(NAME_LOOKUP_RESERVE_MS, execution.remainingMs() / 2),
      )
    : FILE_ANSWER_RESERVE_MS;
  const finishedIdentityRows = await orIncomplete(
    execution.query(
      async (queryDb, renewTimeout) =>
        queryFileIdentityRows(
          queryDb,
          spaceId,
          query,
          limit,
          narrow,
          renewTimeout,
          snippetFor(queryDb),
          identityProgress,
        ),
      { reserveMs: nameReserveMs },
    ),
    null,
  );
  const identityRows = finishedIdentityRows ?? identityProgress.rows;
  // Names alone fill the page: only a file ranking above its last row can still
  // enter it, so the ordered text match need not look below that row.
  const order = assetUsageOrder(narrow.sort);
  const lastRow = identityRows.length >= limit ? identityRows[limit - 1] : undefined;
  // A Date drops PostgreSQL's microseconds: round outward, never past a tie.
  const reachesPage = lastRow
    ? order.ascending
      ? lte(busabaseAssetUsages[order.column], new Date(lastRow[order.column].getTime() + 1))
      : gte(busabaseAssetUsages[order.column], lastRow[order.column])
    : undefined;
  // Which assets' indexed text holds the phrase. Its own statement and its own
  // time limit (see `matchAssetTextAssetIds`): a phrase the index cannot serve
  // costs as much as the space has text, and running out of time here must
  // still leave the file-name matches to answer with.
  let matchedAssetIds: string[] = [];
  let contentPartial = false;
  // Apart from `timedOut`: a text match that recovers says nothing about names.
  let contentTimedOut = false;
  // Capped or out of time, that match holds whichever files it reached first,
  // not the ones this page shows: the newest file is as likely as any to be
  // missing. Walk the page's own files in its order instead. A complete walk
  // makes the page exact, so there is nothing left to disclose; running out of
  // time keeps what was found.
  const walkInOrder = async () => {
    const inOrderMs = Math.min(
      CONTENT_MATCH_STATEMENT_MS,
      execution.remainingMs() - CONTENT_MATCH_RESERVE_MS,
    );
    if (inOrderMs >= CONTENT_MATCH_IN_ORDER_MIN_MS) {
      const until = Date.now() + inOrderMs;
      const orderedIds = new Set<string>();
      let offset = 0;
      let pageSize = CONTENT_WALK_FIRST_PAGE;
      while (Date.now() < until && orderedIds.size < limit) {
        try {
          const page = await execution.query(async (queryDb) => {
            const found = await matchAssetTextAssetIdsInOrderPage(queryDb, spaceId, query, {
              statementMs: Math.max(1, until - Date.now()),
              limit: limit - orderedIds.size,
              pageSize,
              offset,
              scope: and(assetUsageScope(queryDb, spaceId, narrow), reachesPage),
              order,
            });
            // These are completed reads. Keep them even if the transaction's
            // final deadline checkpoint rejects the page after it has returned.
            const needed = limit - orderedIds.size;
            for (const id of found.assetIds) orderedIds.add(id);
            // A concurrent edit can move a usage between pages. Repeated ids
            // must not fill the requested window or claim a complete answer.
            const complete =
              found.complete && (found.assetIds.length < needed || orderedIds.size >= limit);
            matchedAssetIds = complete
              ? [...orderedIds]
              : [...new Set([...orderedIds, ...matchedAssetIds])];
            return { ...found, complete };
          });
          contentPartial = !page.complete;
          if (page.complete) contentTimedOut = false;
          if (page.complete || page.stopped) break;
          offset += page.checkedAssets;
          pageSize *= 4;
        } catch (error) {
          if (getSearchExecutionOutcome(error) !== "timeout") throw error;
          contentPartial = true;
          contentTimedOut = true;
          break;
        }
      }
    }
  };
  // More matches than one lookup lists: asking again would list the same ones.
  let indexCapped = false;
  const matchByIndex = async (statementMs: number) => {
    const before = matchedAssetIds;
    try {
      const match = await execution.query(async (queryDb) =>
        matchAssetTextAssetIds(queryDb, spaceId, query, { statementMs }),
      );
      matchedAssetIds = [...new Set([...before, ...match.assetIds])];
      contentPartial = match.capped;
      indexCapped = match.capped;
      contentTimedOut = false;
    } catch (error) {
      if (getSearchExecutionOutcome(error) !== "timeout") throw error;
      contentPartial = true;
      contentTimedOut = true;
    }
  };
  if (scanContent) {
    contentPartial = true;
    // The index answers a rare word completely in milliseconds. A common one it
    // reads and folds match by match, while the newest files fill the page: a
    // word that takes longer than this is looked for there. A word common in
    // names is common in text too, and one without trigrams has no index.
    if (!identityProgress.common && hasTrigram(query)) await matchByIndex(CONTENT_LOOKUP_MS);
    if (contentPartial) await walkInOrder();
    if (contentPartial && !indexCapped) {
      await matchByIndex(
        Math.max(
          500,
          Math.min(CONTENT_MATCH_STATEMENT_MS, execution.remainingMs() - CONTENT_MATCH_RESERVE_MS),
        ),
      );
    }
  }
  if (contentTimedOut) timedOut = true;
  // First, because these files are already found and only need reading by id.
  const contentRows =
    matchedAssetIds.length > 0
      ? await orIncomplete(
          execution.query(async (queryDb) =>
            queryAssetUsageRows(
              queryDb,
              spaceId,
              inArray(busabaseAssets.id, matchedAssetIds),
              limit,
              narrow,
              snippetFor(queryDb),
            ),
          ),
          [],
        )
      : [];
  // From here every match is in hand. Not finishing the coverage check makes
  // the answer "may be incomplete"; it does not make a finished search fail.
  const foundEverything = !timedOut;
  // Typeahead never reads text, so only a timeout leaves it with something to
  // disclose.
  const truncated =
    timedOut ||
    (scanContent &&
      (contentPartial ||
        query.length > ASSET_SEARCH_OVERLAP_CHARS ||
        (await orIncomplete(
          execution.query(
            async (queryDb, renewTimeout) =>
              visibleUnindexedText(queryDb, spaceId, narrow, renewTimeout),
            { reserveMs: FILE_ANSWER_RESERVE_MS },
          ),
          true,
        ))));
  const seen = new Set<string>();
  const rows = [...identityRows, ...contentRows].filter((row) => {
    const key = rowResultKey(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    results: rows.map((row) =>
      toSortableFileResult(
        row,
        row.contentSnippet
          ? buildNodeSnippet(row.contentSnippet, query)
          : [row.nodeDescription, row.usagePath, row.fileName].filter(Boolean).join(" "),
        narrow.sort,
      ),
    ),
    truncated,
    timedOut: !foundEverything,
  };
};

const searchWithinBudget = async (
  input: z.input<typeof searchInputSchema>,
  execution: SearchExecution,
): Promise<SearchResponseVO> => {
  const db = await getDb();
  const parsed = searchInputSchema.parse(input);
  const query = parsed.query.trim();
  if (!query) {
    const response = {
      contentTruncated: false,
      hasMore: false,
      limit: parsed.limit,
      offset: parsed.offset,
      query,
      results: [],
    };
    return response;
  }

  // Every source contributes the same prefix needed to answer this GLOBAL
  // page. Paging one source in SQL and replaying the others on page 2 either
  // duplicates them or drops them entirely. Taking offset + limit + 1 from
  // each source is sufficient: no item below that prefix can enter this page
  // after the source lists are merged, and the extra row answers `hasMore`.
  const candidateWindow = parsed.offset + parsed.limit + 1;
  const pattern = literalSearchPattern(query);
  const spaceId = getContextSpaceId();

  // No `sources` means every caller before this parameter existed — search
  // everything, unchanged behavior.
  const wantsSource = (source: SearchSource) => !parsed.sources || parsed.sources.includes(source);
  const wantsRecords = wantsSource("records");
  const wantsFiles = wantsSource("files");
  const wantsNames = wantsSource("names");
  const wantsNodes = wantsSource("nodes");

  /**
   * `inNodeId` resolved to the concrete set of node ids it covers.
   *
   * Done once here rather than per source: all four need the same answer, and
   * the walk costs one query per tree LEVEL, not per source. `undefined` when
   * the caller passed no `inNodeId`, which every condition below treats as
   * "no restriction" rather than "restrict to nothing".
   */
  await execution.beforeQuery();
  const inNodeId = parsed.inNodeId;
  const subtreeIds = inNodeId
    ? await execution.query(async (queryDb) => collectSubtreeIds(queryDb, inNodeId))
    : undefined;
  const narrowing: SearchNarrowing = {
    sort: parsed.sort,
    updatedAfter: parsed.updatedAfter,
    updatedBefore: parsed.updatedBefore,
    subtreeIds,
    createdBy: parsed.createdBy,
  };

  const projectionEligibility = and(
    eq(busabaseFieldValues.spaceId, spaceId),
    isNotNull(busabaseFieldValues.valueText),
    isNull(busabaseFieldValues.deletedAt),
    // Node ACL, applied IN the candidate SQL (not post-filtered) so
    // pagination/hasMore never over-counts hidden rows — a mismatch
    // there would both break paging and leak that private rows exist.
    buildBaseVisibilityExists(db, busabaseFieldValues.baseId),
    // Canonical record projections can outlive an archived record.
    // Exclude those rows BEFORE LIMIT so they cannot consume the
    // candidate window and make a page short after hydration. Change
    // request projections are searchable only while the request is OPEN:
    // a merged one is already represented by its record (and kept
    // matching after that record was deleted or its Base archived), and a
    // rejected/abandoned one is history, not workspace content.
    or(
      exists(
        db
          .select({ one: sql`1` })
          .from(busabaseChangeRequests)
          .where(
            and(
              eq(busabaseChangeRequests.id, busabaseFieldValues.changeRequestId),
              inArray(busabaseChangeRequests.status, OPEN_CHANGE_REQUEST_STATUSES),
            ),
          ),
      ),
      exists(
        db
          .select({ one: sql`1` })
          .from(busabaseRecords)
          .where(
            and(
              eq(busabaseRecords.id, busabaseFieldValues.recordId),
              eq(busabaseRecords.status, "active"),
            ),
          ),
      ),
    ),
    // "A field value edited inside the window" — filtered before the
    // GROUP BY, so it reads as "this record was touched then" rather
    // than needing a HAVING over the aggregate.
    dateRangeCondition(busabaseFieldValues.updatedAt, parsed),
    // Creator, for the two things this projection can produce. A field
    // value has no creator of its own — it is a cell, not an authored
    // object — so the question is asked of whichever parent this row
    // belongs to: the RECORD's `created_by`, or the CHANGE REQUEST's
    // `submitted_by`. `or` rather than two branches because a single
    // projection row carries exactly one of the two ids and the other
    // EXISTS simply finds nothing.
    parsed.createdBy
      ? or(
          exists(
            db
              .select({ one: sql`1` })
              .from(busabaseRecords)
              .where(
                and(
                  eq(busabaseRecords.id, busabaseFieldValues.recordId),
                  eq(busabaseRecords.createdBy, parsed.createdBy),
                ),
              ),
          ),
          exists(
            db
              .select({ one: sql`1` })
              .from(busabaseChangeRequests)
              .where(
                and(
                  eq(busabaseChangeRequests.id, busabaseFieldValues.changeRequestId),
                  eq(busabaseChangeRequests.submittedBy, parsed.createdBy),
                ),
              ),
          ),
        )
      : undefined,
    // A field value knows its Base, and a Base knows its node — which
    // is what `inNodeId` is expressed in.
    subtreeIds
      ? exists(
          db
            .select({ one: sql`1` })
            .from(busabaseBases)
            .where(
              and(
                eq(busabaseBases.id, busabaseFieldValues.baseId),
                idInList(busabaseBases.nodeId, subtreeIds),
              ),
            ),
        )
      : undefined,
  );
  const windowRows = recordSearchWindowRows(candidateWindow);
  // Matching takes up to half of what is left, but never so much that the
  // stages after it (ordering, reading and hydrating the rows) lose their
  // reserve: they must always have the time to answer from what was found.
  const leftAtStart = execution.remainingMs();
  const matchBudgetMs = planMatchBudgetMs(leftAtStart);
  const answerMargin = answerMarginMs(leftAtStart);
  await execution.beforeQuery();
  const progress: MatchProgress = { rows: [] };
  let matches: { rows: MatchRow[]; truncated: boolean } = { rows: [], truncated: false };
  if (wantsRecords) {
    try {
      matches = await execution.query(
        (queryDb) =>
          findRecordMatches(
            queryDb,
            {
              query,
              spaceId,
              eligibility: projectionEligibility,
              rows: windowRows,
              oldestFirst: parsed.sort === "updated_asc" || parsed.sort === "created_asc",
              scanUntil: Date.now() + matchBudgetMs,
              indexTimeoutMs: matchBudgetMs / 2,
            },
            progress,
          ),
        // A match scope that comes back a little late keeps its matches.
        { lateMs: MATCH_OVERRUN_MS },
      );
    } catch (error) {
      // A statement that is slow to honour its cancellation can bring the scope
      // back long after the deadline, and its result is then thrown away as a
      // timeout. What it had found by then still stands; only a scope that found
      // nothing is a timeout.
      if (getSearchExecutionOutcome(error) !== "timeout" || progress.rows.length === 0) throw error;
      matches = { rows: progress.rows.slice(0, windowRows), truncated: true };
    }
  }

  // From here the matches are in hand and nothing may turn them into a
  // timeout. Relevance ranking is capped and falls back to update order,
  // hydration stops before the deadline and answers with the rows it finished;
  // either way the answer is marked incomplete. Only when not one row could be
  // built is there nothing to answer, and that alone is a timeout.
  execution.assertAlive();
  execution.allowUntil(Date.now() + MIN_ANSWER_MS);
  const rankBudgetMs = Math.min(
    execution.remainingMs() * 0.4,
    execution.remainingMs() - answerMargin - POST_MATCH_RESERVE_MS / 2,
  );
  let rankDegraded = false;
  let projectionRows: MatchGroup[];
  if (parsed.sort !== "relevance" || matches.rows.length === 0) {
    projectionRows = orderMatchGroups(matches.rows, parsed.sort, candidateWindow);
  } else {
    const ranked =
      rankBudgetMs >= MIN_RANK_MS
        ? await execution.query((queryDb) =>
            rankRelevance(queryDb, {
              ids: matches.rows.map((row) => row.id),
              query,
              limit: candidateWindow,
              timeoutMs: rankBudgetMs,
            }),
          )
        : null;
    rankDegraded = ranked === null;
    projectionRows = ranked ?? orderMatchGroups(matches.rows, "updated_desc", candidateWindow);
  }

  // More matches than the window holds, or the scan ran out of time: the
  // ranking covered only the newest (for ascending sorts, oldest) of them.
  let recordsTruncated = matches.truncated || rankDegraded;
  const recordIds = projectionRows
    .map((row) => row.recordId)
    .filter((recordId): recordId is string => Boolean(recordId));
  const changeRequestIds = projectionRows
    .map((row) => row.changeRequestId)
    .filter((changeRequestId): changeRequestId is string => Boolean(changeRequestId));

  await execution.beforeQuery();
  const [recordRows, changeRequestRows, baseRows] = await Promise.all([
    // Hydration by primary key, bounded by the candidate window: plain reads.
    recordIds.length > 0
      ? execution.read(async (readDb) =>
          readDb
            .select()
            .from(busabaseRecords)
            .where(
              and(inArray(busabaseRecords.id, recordIds), eq(busabaseRecords.status, "active")),
            ),
        )
      : Promise.resolve([]),
    changeRequestIds.length > 0
      ? execution.read(async (readDb) =>
          readDb
            .select()
            .from(busabaseChangeRequests)
            .where(
              and(
                inArray(busabaseChangeRequests.id, changeRequestIds),
                inArray(busabaseChangeRequests.status, OPEN_CHANGE_REQUEST_STATUSES),
              ),
            ),
        )
      : Promise.resolve([]),
    wantsNames
      ? execution.query(async (queryDb) =>
          queryDb
            // `getTableColumns` keeps the row FLAT. A bare `.select()` with a
            // join returns `{ busabase_bases: {...}, busabase_nodes: {...} }`,
            // which every consumer of these rows below would have to unwrap —
            // the join exists only to reach the node's timestamps, not to add
            // columns to the result.
            .select({
              ...getTableColumns(busabaseBases),
              // The node's timestamps, NOT the Base's `createdAt`. This query
              // both filters and orders by `busabaseNodes.updatedAt` (see below),
              // so the global merge has to be handed the same value — sorting the
              // merged list by a column the row was not selected on is how a
              // "sorted" list ends up in an order nobody asked for.
              nodeCreatedAt: busabaseNodes.createdAt,
              nodeUpdatedAt: busabaseNodes.updatedAt,
              nodeCreatedBy: busabaseNodes.createdBy,
            })
            .from(busabaseBases)
            // `busabase_bases` carries only `createdAt` — no `updatedAt`, no
            // creator. Its owning NODE has both, so date, author and sort all
            // resolve through the node rather than being faked from `createdAt`
            // or silently dropping Bases whenever one of those filters is used.
            // Dropping them would look like "no Bases matched", which is the
            // failure mode this whole series exists to remove.
            .innerJoin(busabaseNodes, eq(busabaseNodes.id, busabaseBases.nodeId))
            .where(
              and(
                eq(busabaseBases.spaceId, spaceId),
                isNull(busabaseBases.archivedAt),
                buildNodeVisibilityExists(db, busabaseBases.nodeId),
                dateRangeCondition(busabaseNodes.updatedAt, narrowing),
                // A Base has no creator column of its own; it answers through the
                // owning node this query already joins for its dates and sort.
                createdByCondition(busabaseNodes.createdBy, narrowing),
                subtreeIds ? idInList(busabaseBases.nodeId, subtreeIds) : undefined,
                or(
                  ilike(busabaseBases.name, pattern),
                  ilike(busabaseBases.description, pattern),
                  ilike(busabaseBases.slug, pattern),
                  exists(
                    db
                      .select({ one: sql`1` })
                      .from(busabaseBaseFields)
                      .where(
                        and(
                          eq(busabaseBaseFields.baseId, busabaseBases.id),
                          eq(busabaseBaseFields.spaceId, spaceId),
                          or(
                            ilike(busabaseBaseFields.name, pattern),
                            ilike(busabaseBaseFields.slug, pattern),
                          ),
                        ),
                      ),
                  ),
                ),
              ),
            )
            .orderBy(
              orderForSort(
                narrowing.sort,
                { createdAt: busabaseNodes.createdAt, updatedAt: busabaseNodes.updatedAt },
                desc(busabaseNodes.updatedAt),
              ),
            )
            .limit(candidateWindow),
        )
      : Promise.resolve([]),
  ]);

  const baseRowsById = new Map(baseRows.map((base) => [base.id, base]));
  const allBaseIds = [...new Set([...baseRowsById.keys()])];
  await execution.beforeQuery();
  const allBaseFields =
    allBaseIds.length > 0
      ? await execution.read(async (readDb) =>
          readDb
            .select()
            .from(busabaseBaseFields)
            .where(inArray(busabaseBaseFields.baseId, allBaseIds)),
        )
      : [];

  const recordsById = new Map(recordRows.map((record) => [record.id, record]));
  const changeRequestsById = new Map(
    changeRequestRows.map((changeRequest) => [changeRequest.id, changeRequest]),
  );
  // Hydrate in rank order, a few rows at a time, until this time: the rest of
  // the request, less the margin the answer needs to be merged and returned
  // (and, when other sources still have to run, a share for them).
  const hydrateWindowMs = Math.max(
    MIN_HYDRATE_MS,
    Math.max(0, execution.remainingMs() - answerMargin) * (wantsFiles || wantsNodes ? 0.6 : 1),
  );
  const hydrateUntil = Date.now() + hydrateWindowMs;
  // Normally this ends at the deadline; with little time left it is the floor.
  execution.allowUntil(hydrateUntil + answerMargin);
  type HydrationItem =
    | { record: (typeof recordRows)[number] }
    | { changeRequest: (typeof changeRequestRows)[number] };
  const hydrationItems = projectionRows.flatMap((row): HydrationItem[] => {
    if (row.recordId) {
      const record = recordsById.get(row.recordId);
      return record ? [{ record }] : [];
    }
    if (row.changeRequestId) {
      const changeRequest = changeRequestsById.get(row.changeRequestId);
      return changeRequest ? [{ changeRequest }] : [];
    }
    return [];
  });
  const [hydrated, fileSearch] = await Promise.all([
    runWithin(
      hydrationItems,
      async (item): Promise<SortableResult> => {
        if ("record" in item) {
          const vo = await hydrateRecord(item.record);
          return { result: toRecordSearchResult(vo), sortKey: sortKeyFor(parsed.sort, vo) };
        }
        const vo = await hydrateChangeRequest(item.changeRequest);
        return { result: toChangeRequestSearchResult(vo), sortKey: sortKeyFor(parsed.sort, vo) };
      },
      { until: hydrateUntil, chunkSize: HYDRATE_CHUNK_ROWS },
    ),
    wantsFiles
      ? searchAssetBackedFiles(query, candidateWindow, narrowing, parsed.mode === "full", execution)
      : Promise.resolve({ results: [] as SortableResult[], truncated: false, timedOut: false }),
  ]);
  const projectionResults = hydrated.results;
  if (!hydrated.complete) recordsTruncated = true;

  // With matches in hand, running out of time costs only what was not searched
  // yet: the answer is returned and marked incomplete. A canceled request still
  // stops, and with nothing found the deadline is still a timeout.
  const hasMatches = projectionResults.length + baseRows.length + fileSearch.results.length > 0;
  if (hasMatches) execution.assertAlive();
  else await execution.beforeQuery();
  let nodeContent = { results: [] as SortableResult[], truncated: false };
  if (wantsNodes) {
    if (hasMatches && execution.remainingMs() <= 0) {
      nodeContent.truncated = true;
    } else {
      try {
        nodeContent = await searchNodeContent(
          db,
          spaceId,
          query,
          candidateWindow,
          narrowing,
          parsed.mode,
          execution,
        );
      } catch (error) {
        if (!hasMatches || getSearchExecutionOutcome(error) !== "timeout") throw error;
        nodeContent.truncated = true;
      }
    }
  }
  if (hasMatches) execution.allowUntil(Date.now() + MIN_ANSWER_MS);

  const baseResults = [...baseRowsById.values()].map((base) => ({
    result: toBaseSearchResult(
      toBaseVO(
        base,
        allBaseFields.filter((field) => field.baseId === base.id),
      ),
      base.nodeCreatedBy ?? null,
    ),
    // The Base row's own `createdAt` is deliberately NOT used: the query
    // filtered and ordered on the owning node, so the merge has to see the same
    // instant. A Base renamed long after it was created would otherwise sort as
    // though nothing had happened to it.
    sortKey: sortKeyFor(parsed.sort, {
      createdAt: base.nodeCreatedAt?.toISOString() ?? null,
      updatedAt: base.nodeUpdatedAt?.toISOString() ?? null,
    }),
  }));

  const dedupedResults = new Map<string, SortableResult>();
  for (const entry of [
    ...projectionResults,
    ...baseResults,
    ...fileSearch.results,
    ...nodeContent.results,
  ]) {
    dedupedResults.set(`${entry.result.kind}:${entry.result.id}`, entry);
  }
  // An unfinished content lookup cannot establish that there are no matches.
  // Preserve other sources' answers, but never present a timed-out first page
  // with nothing to show as a successful empty search.
  if (fileSearch.timedOut && dedupedResults.size === 0 && parsed.offset === 0) {
    execution.giveUp();
  }
  // Rows were found but not one could be built in time, and no other source
  // has anything: there is nothing to answer with, which alone is a timeout.
  if (!hydrated.complete && hydrated.results.length === 0 && dedupedResults.size === 0) {
    execution.giveUp();
  }
  // Merge FIRST, slice second. Slicing per-source order and then sorting the
  // survivors would return whichever 20 happened to be concatenated first,
  // re-ordered — an answer that looks sorted and is simply the wrong 20.
  const mergedResults = mergeBySort([[...dedupedResults.values()]], parsed.sort);
  const results = mergedResults.slice(parsed.offset, parsed.offset + parsed.limit);

  const response = {
    // Reported even when this page has hits: it says the ANSWER may be
    // incomplete, which is exactly what a caller needs in order to describe an
    // empty or thin result honestly (spec D2b). ORed across every source that
    // can be capped — node content, file content and the record match window
    // are independent ways the same promise can break.
    contentTruncated: recordsTruncated || nodeContent.truncated || fileSearch.truncated,
    hasMore: mergedResults.length > parsed.offset + parsed.limit,
    limit: parsed.limit,
    offset: parsed.offset,
    query,
    results,
  };
  return response;
};

/** Candidate SQL has a statement budget; hydration and host callbacks run after its transaction releases. */
export const searchBusabase = async (
  input?: z.input<typeof searchInputSchema>,
  options: { signal?: AbortSignal } = {},
): Promise<SearchResponseVO> => {
  const startedAt = Date.now();
  const parsed = searchInputSchema.parse(input);
  let response: SearchResponseVO | undefined;
  let failure: unknown;
  try {
    await ensureReady();
    const db = await getDb();
    response = await withSearchExecution(db, parsed.mode, options.signal, (_tx, execution) =>
      searchWithinBudget(parsed, execution),
    );
    return response;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    recordSearchRequest({
      name: "search.request.completed",
      outcome: failure ? getSearchExecutionOutcome(failure) : "success",
      durationMs: Date.now() - startedAt,
      mode: parsed.mode,
      surface: parsed.surface ?? "api",
      resultCount: response?.results.length ?? 0,
      emptyPage: (response?.results.length ?? 0) === 0,
      hasMore: response?.hasMore ?? false,
      offset: parsed.offset,
      sourceCount: parsed.sources ? new Set(parsed.sources).size : SEARCH_SOURCES.length,
    });
  }
};
