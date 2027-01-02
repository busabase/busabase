import "server-only";

/**
 * The comments that mention somebody — the read half of `@`-mentioning a teammate.
 *
 * The write half (PR #6981) already records every mention in
 * `busabase_comment_mentions` with a nullable `readAt`, and deliberately
 * pre-stamps `readAt` on a self-mention. That table IS the notification
 * record; this module only reads it. There is no notifications table, no
 * bell, and no schema change here — see `ai-mention-agent-integration.md`
 * §7.6 for why that was the design rather than an omission.
 */

import type { CommentSubjectType, UserRefVO } from "busabase-contract/types";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getContextSpaceId, resolveActorId, resolveUserRefs } from "../context";
import type { getDb } from "../db";
import {
  busabaseCommentMentions,
  busabaseComments,
  busabaseNodes,
  type CommentPO,
} from "../db/schema";
import { loadRecordTitles, placeOfRecord } from "../domains/base/logic/record-titles";
import { busabaseBases, busabaseRecords } from "../domains/base/schema";
import { busabaseTasks } from "../domains/tasks/schema/tasks";
import { buildCommentAclSql } from "./acl-list-sql";
import { assertAuditSubjectPermission, isAuditVisibilityMiss } from "./audit";
import { COMMENT_QUERY_PARAM } from "./comment-mentions";
import { CURRENT_USER_ID, now } from "./kernel";

type Db = Awaited<ReturnType<typeof getDb>>;

/**
 * Who "me" is for this inbox.
 *
 * `resolveActorId` returns the host-injected actor when there is one and falls
 * back to its argument otherwise — and the open-source single-user host
 * injects nothing. Passing `""` there would make the inbox belong to nobody,
 * so the fallback has to be the same `CURRENT_USER_ID` that `createComment`
 * defaults `authorId` to. If the two disagreed, a local user would write
 * mentions as `local-admin` and then read an inbox belonging to someone else —
 * which is exactly what the first live run of this code did.
 */
const currentActorId = () => resolveActorId(CURRENT_USER_ID);

export interface MentionInboxItem {
  commentId: string;
  subjectType: CommentSubjectType;
  subjectId: string;
  body: string;
  authorId: string;
  author: UserRefVO | null;
  createdAt: string;
  unread: boolean;
  href: string | null;
  place: string | null;
}

export interface MentionInboxPage {
  items: MentionInboxItem[];
  total: number;
  unreadCount: number;
}

/**
 * Where a mention row sends you.
 *
 * `change_request` and `operation` both live on a change request page, so both
 * key off `changeRequestId` rather than `subjectType` — an operation-scoped
 * comment whose CR is gone has nowhere better to go than nowhere.
 *
 * `commit` has no destination at all: the dashboard has no commit detail
 * route. It still returns a row with `href: null` rather than being filtered
 * out. Dropping it would mean the one case where being mentioned silently
 * fails to reach you, which is the exact failure this whole feature exists to
 * end — a row you cannot click still tells you someone wants your attention.
 */
const hrefFor = (
  comment: CommentPO,
  recordLocation: { baseSlug: string; recordId: string } | undefined,
  nodeLocation: { type: string; slug: string } | undefined,
): string | null => {
  const { subjectType, subjectId, changeRequestId } = comment;
  if (comment.taskId) return `/tasks/${comment.taskId}?${COMMENT_QUERY_PARAM}=${comment.id}`;
  if (nodeLocation) {
    // The page opens its comments on this discussion (`useOpenLinkedComment`).
    return `/${nodeLocation.type}/${encodeURIComponent(nodeLocation.slug)}?${COMMENT_QUERY_PARAM}=${comment.id}`;
  }
  if (subjectType === "operation" && changeRequestId) {
    return `/inbox/${changeRequestId}/${subjectId}`;
  }
  if (changeRequestId) return `/inbox/${changeRequestId}`;
  if (subjectType === "record" && recordLocation) {
    return `/base/${recordLocation.baseSlug}/${recordLocation.recordId}`;
  }
  return null;
};

/**
 * Page and name of the content each comment is on. Batched: a record comment
 * only carries the record id and needs its Base's slug, a node comment its slug.
 */
export const locateComments = async (
  db: Db,
  comments: readonly CommentPO[],
): Promise<Map<string, { href: string | null; name: string | null }>> => {
  const recordIds = comments.flatMap((comment) => comment.recordId ?? []);
  const nodeIds = comments.flatMap((comment) => comment.nodeId ?? []);
  const taskIds = comments.flatMap((comment) => comment.taskId ?? []);
  const [records, nodes, tasks, recordTitles] = await Promise.all([
    recordIds.length > 0
      ? db
          .select({
            recordId: busabaseRecords.id,
            baseSlug: busabaseBases.slug,
            name: busabaseBases.name,
          })
          .from(busabaseRecords)
          .innerJoin(busabaseBases, eq(busabaseBases.id, busabaseRecords.baseId))
          .where(inArray(busabaseRecords.id, recordIds))
      : [],
    nodeIds.length > 0
      ? db
          .select({
            id: busabaseNodes.id,
            type: busabaseNodes.type,
            slug: busabaseNodes.slug,
            name: busabaseNodes.name,
          })
          .from(busabaseNodes)
          .where(inArray(busabaseNodes.id, nodeIds))
      : [],
    taskIds.length > 0
      ? db
          .select({ id: busabaseTasks.id, title: busabaseTasks.title })
          .from(busabaseTasks)
          .where(inArray(busabaseTasks.id, taskIds))
      : [],
    loadRecordTitles(db, recordIds),
  ]);
  const recordById = new Map(records.map((record) => [record.recordId, record]));
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const taskTitles = new Map(tasks.map((task) => [task.id, task.title]));
  return new Map(
    comments.map((comment) => {
      const record = comment.recordId ? recordById.get(comment.recordId) : undefined;
      const node = comment.nodeId ? nodeById.get(comment.nodeId) : undefined;
      return [
        comment.id,
        {
          href: hrefFor(comment, record, node),
          name:
            (comment.taskId ? taskTitles.get(comment.taskId) : undefined) ??
            node?.name ??
            (record && placeOfRecord(record.name, recordTitles.get(record.recordId))) ??
            null,
        },
      ];
    }),
  );
};

/** For the few comments whose scope SQL cannot place: on a change request for a node that does not exist yet. */
export const isCommentSubjectReadable = async (
  subject: Pick<CommentPO, "changeRequestId" | "operationId" | "commitId">,
): Promise<boolean> => {
  const { changeRequestId, operationId, commitId } = subject;
  try {
    await assertAuditSubjectPermission({ changeRequestId, operationId, commitId }, "read");
    return true;
  } catch (error) {
    if (!isAuditVisibilityMiss(error)) throw error;
    return false;
  }
};

/** Enough for one question. More of them together get a price at which the plan is compiled again. */
const READABLE_AT_ONCE = 100;

/**
 * Of these comments, the ids of those the caller may read.
 *
 * For whoever has already found the comments they are after. The rule is a large
 * piece of SQL. Inside a query that still has to search, PostgreSQL prices it for
 * every comment of the space, takes the query for an enormous one and compiles
 * it: seconds of work on every call, to check a dozen rows. Agents ask for what
 * waits for them all the time, and that alone kept the database busy.
 */
export const findReadableComments = async (
  db: Db,
  comments: readonly Pick<CommentPO, "id" | "changeRequestId" | "operationId" | "commitId">[],
): Promise<Set<string>> => {
  const readable = new Set<string>();
  const acl = buildCommentAclSql(db, "few");
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const ids = [...byId.keys()];
  for (let from = 0; from < ids.length; from += READABLE_AT_ONCE) {
    const rows = await db
      .select({ id: busabaseComments.id, needsScopeCheck: sql<boolean>`${acl.needsScopeCheck}` })
      .from(busabaseComments)
      .where(
        and(inArray(busabaseComments.id, ids.slice(from, from + READABLE_AT_ONCE)), acl.visible),
      );
    for (const { id, needsScopeCheck } of rows) {
      const comment = byId.get(id);
      if (comment && (!needsScopeCheck || (await isCommentSubjectReadable(comment)))) {
        readable.add(id);
      }
    }
  }
  return readable;
};

/**
 * The comments that mention this actor, newest first, limited to content they
 * can STILL open.
 *
 * Being mentioned grants nothing: someone moved off a project keeps the mention
 * row but must stop seeing what was written there, in the list and in every
 * count.
 *
 * One entry per comment, not per mention: being named twice in one comment is
 * legitimate (each span renders its own chip) but it is still one thing to go
 * read. It is unread while ANY of its mentions is; reading it clears them all
 * together, so the two agree.
 */
const readableMentions = async (
  db: Db,
  actorId: string,
  spaceId: string,
): Promise<{ authorId: string; id: string; unread: boolean }[]> => {
  const mentions = await db
    .select({
      id: busabaseComments.id,
      authorId: busabaseComments.authorId,
      changeRequestId: busabaseComments.changeRequestId,
      operationId: busabaseComments.operationId,
      commitId: busabaseComments.commitId,
      unread: sql<boolean>`bool_or(${busabaseCommentMentions.readAt} is null)`,
    })
    .from(busabaseCommentMentions)
    .innerJoin(busabaseComments, eq(busabaseComments.id, busabaseCommentMentions.commentId))
    .where(
      and(
        eq(busabaseCommentMentions.targetType, "member"),
        eq(busabaseCommentMentions.targetId, actorId),
        eq(busabaseComments.spaceId, spaceId),
      ),
    )
    .groupBy(busabaseComments.id)
    .orderBy(desc(sql`max(${busabaseCommentMentions.createdAt})`), desc(busabaseComments.id));
  const readable = await findReadableComments(db, mentions);
  return mentions.filter(({ id }) => readable.has(id));
};

/** Comments with at least one unread mention: the tab badge. */
const countUnread = (mentions: readonly { unread: boolean }[]): number =>
  mentions.filter(({ unread }) => unread).length;

const countUnreadMentions = async (db: Db, actorId: string, spaceId: string): Promise<number> =>
  countUnread(await readableMentions(db, actorId, spaceId));

/**
 * One page of the caller's mentions.
 *
 * Always the caller's: the actor comes from context, never from input. A
 * mention inbox that accepted a user id would be a way to read the workspace's
 * comments by proxy.
 */
export const listMentionInbox = async (
  db: Db,
  input: { authorId?: string; page: number; pageSize: number },
): Promise<MentionInboxPage> => {
  const actorId = currentActorId();
  const spaceId = getContextSpaceId();
  const offset = (input.page - 1) * input.pageSize;

  const everybodys = await readableMentions(db, actorId, spaceId);
  const unreadCount = countUnread(everybodys);
  const mentions = input.authorId
    ? everybodys.filter(({ authorId }) => authorId === input.authorId)
    : everybodys;
  const total = mentions.length;
  const shown = mentions.slice(offset, offset + input.pageSize);
  if (shown.length === 0) return { items: [], total, unreadCount };

  const commentIds = shown.map(({ id }) => id);
  const comments = await db
    .select()
    .from(busabaseComments)
    .where(inArray(busabaseComments.id, commentIds));
  const commentById = new Map(comments.map((comment) => [comment.id, comment]));

  const [places, users] = await Promise.all([
    locateComments(db, comments),
    resolveUserRefs(comments.map((comment) => comment.authorId)),
  ]);

  const items: MentionInboxItem[] = [];
  for (const { id, unread } of shown) {
    const comment = commentById.get(id);
    if (!comment) continue;
    items.push({
      commentId: comment.id,
      subjectType: comment.subjectType as CommentSubjectType,
      subjectId: comment.subjectId,
      body: comment.body,
      authorId: comment.authorId,
      author: users.get(comment.authorId) ?? null,
      createdAt: comment.createdAt.toISOString(),
      unread,
      href: places.get(comment.id)?.href ?? null,
      place: places.get(comment.id)?.name ?? null,
    });
  }
  return { items, total, unreadCount };
};

/**
 * Stamp every unread mention this caller has on one comment.
 *
 * ALL of them, not one: a comment that named you twice produced two rows but
 * is a single entry in the list, so clearing one and leaving the other would
 * leave the badge counting a comment the user has already read.
 */
export const markMentionsRead = async (
  db: Db,
  input: { commentId: string },
): Promise<{ marked: number; unreadCount: number }> => {
  const actorId = currentActorId();
  const spaceId = getContextSpaceId();

  // Scope the write through the comment's space so a caller cannot stamp rows
  // on a comment outside the space they are acting in.
  const [comment] = await db
    .select({ id: busabaseComments.id })
    .from(busabaseComments)
    .where(and(eq(busabaseComments.id, input.commentId), eq(busabaseComments.spaceId, spaceId)))
    .limit(1);
  if (!comment) {
    return { marked: 0, unreadCount: await countUnreadMentions(db, actorId, spaceId) };
  }

  const stamped = await db
    .update(busabaseCommentMentions)
    .set({ readAt: now() })
    .where(
      and(
        eq(busabaseCommentMentions.commentId, input.commentId),
        eq(busabaseCommentMentions.targetType, "member"),
        eq(busabaseCommentMentions.targetId, actorId),
        isNull(busabaseCommentMentions.readAt),
      ),
    )
    .returning();

  return {
    marked: stamped.length,
    unreadCount: await countUnreadMentions(db, actorId, spaceId),
  };
};
