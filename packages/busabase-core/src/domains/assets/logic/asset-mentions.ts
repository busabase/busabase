import "server-only";

/**
 * Files that people put into words: what a task says, and a comment.
 *
 * Neither is a node, so such a file is mounted nowhere (`busabase_asset_usages`
 * knows content only). The text itself is the record of it: it names the file by
 * its stable address. Everything that asks "may they open it" or "is it still
 * needed" reads it from there, so there is no second list to keep in step.
 *
 * One rule for both questions: words show a file when whoever wrote them also
 * uploaded it. Naming somebody else's upload opens nothing and keeps nothing.
 */

import { and, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { getContextSpaceId, isPublicVisitor, isSpaceBoundCredential } from "../../../context";
import type { getDb } from "../../../db";
import { busabaseComments } from "../../../db/schema";
import { buildTaskAclSql } from "../../../logic/acl-list-sql";
import { findReadableComments, locateComments } from "../../../logic/mention-inbox";
import { busabaseTasks } from "../../tasks/schema/tasks";
import { busabaseAssets } from "../schema/assets";
import {
  ASSET_CONTENT_ROUTE_PREFIX,
  buildAssetContentUrl,
  extractAssetContentIds,
} from "../utils/asset-content-url";

type Db = Awaited<ReturnType<typeof getDb>>;

interface UploadedAsset {
  id: string;
  createdBy: string | null;
}

/** A place in somebody's words that shows a file. */
export interface AssetMention {
  kind: "task" | "comment";
  id: string;
  title: string | null;
  href: string | null;
}

/** More places than anybody reads; what matters past the first is that there is one. */
const MENTIONS_LISTED = 50;

const names = (text: SQL, assetId: string): SQL =>
  sql`strpos(${text}, ${buildAssetContentUrl(assetId)}) > 0`;

const taskWords = sql`${busabaseTasks.brief}::text`;
const commentWords = sql`${busabaseComments.body}`;

/** The places showing this file that the caller can open, newest first. */
export const listVisibleAssetMentions = async (
  db: Db,
  { id, createdBy }: UploadedAsset,
  limit = MENTIONS_LISTED,
): Promise<AssetMention[]> => {
  // Tasks and comments are between members: never for a link holder or a published site's key.
  if (!createdBy || isPublicVisitor() || isSpaceBoundCredential()) return [];
  const spaceId = getContextSpaceId();
  const tasks = await db
    .select({ id: busabaseTasks.id, title: busabaseTasks.title })
    .from(busabaseTasks)
    .where(
      and(
        eq(busabaseTasks.spaceId, spaceId),
        eq(busabaseTasks.requesterId, createdBy),
        names(taskWords, id),
        buildTaskAclSql(db),
      ),
    )
    .orderBy(desc(busabaseTasks.createdAt))
    .limit(limit);
  const found = tasks.map(
    (task): AssetMention => ({ kind: "task", ...task, href: `/tasks/${task.id}` }),
  );
  if (found.length >= limit) return found;

  const comments = await db
    .select()
    .from(busabaseComments)
    .where(
      and(
        eq(busabaseComments.spaceId, spaceId),
        eq(busabaseComments.authorId, createdBy),
        names(commentWords, id),
      ),
    )
    .orderBy(desc(busabaseComments.createdAt))
    .limit(MENTIONS_LISTED);
  if (comments.length === 0) return found;
  const readable = await findReadableComments(db, comments);
  const shown = comments
    .filter((comment) => readable.has(comment.id))
    .slice(0, limit - found.length);
  const places = await locateComments(db, shown);
  return [
    ...found,
    ...shown.map((comment): AssetMention => {
      const place = places.get(comment.id);
      return {
        kind: "comment",
        id: comment.id,
        title: place?.name ?? null,
        href: place?.href ?? null,
      };
    }),
  ];
};

/** Whether the caller can see any words that show this file. */
export const isAssetShownToCaller = async (db: Db, asset: UploadedAsset): Promise<boolean> =>
  (await listVisibleAssetMentions(db, asset, 1)).length > 0;

/**
 * How many tasks and comments show each of these files, whether or not the caller
 * can see them: the answer decides if a file may go, and that must not depend on
 * who asks.
 */
export const countAssetMentions = async (
  db: Db,
  assets: readonly UploadedAsset[],
): Promise<Map<string, number>> => {
  const counts = new Map<string, number>();
  const uploaderOf = new Map(assets.map(({ id, createdBy }) => [id, createdBy]));
  const uploaders = [...new Set(assets.flatMap(({ createdBy }) => createdBy ?? []))];
  if (uploaders.length === 0) return counts;
  const spaceId = getContextSpaceId();
  const showsAnyFile = (text: SQL) => sql`strpos(${text}, ${`${ASSET_CONTENT_ROUTE_PREFIX}/`}) > 0`;
  const [tasks, comments] = await Promise.all([
    db
      .select({ writer: busabaseTasks.requesterId, text: sql<string>`${taskWords}` })
      .from(busabaseTasks)
      .where(
        and(
          eq(busabaseTasks.spaceId, spaceId),
          inArray(busabaseTasks.requesterId, uploaders),
          showsAnyFile(taskWords),
        ),
      ),
    db
      .select({ writer: busabaseComments.authorId, text: busabaseComments.body })
      .from(busabaseComments)
      .where(
        and(
          eq(busabaseComments.spaceId, spaceId),
          inArray(busabaseComments.authorId, uploaders),
          showsAnyFile(commentWords),
        ),
      ),
  ]);
  for (const { text, writer } of [...tasks, ...comments]) {
    for (const assetId of extractAssetContentIds(text)) {
      if (uploaderOf.get(assetId) === writer) counts.set(assetId, (counts.get(assetId) ?? 0) + 1);
    }
  }
  return counts;
};

/** Whether a task or a comment shows this file, whoever asks. */
export const isAssetMentioned = async (db: Db, assetId: string): Promise<boolean> => {
  const [asset] = await db
    .select({ id: busabaseAssets.id, createdBy: busabaseAssets.createdBy })
    .from(busabaseAssets)
    .where(and(eq(busabaseAssets.id, assetId), eq(busabaseAssets.spaceId, getContextSpaceId())))
    .limit(1);
  return asset !== undefined && (await countAssetMentions(db, [asset])).has(assetId);
};
