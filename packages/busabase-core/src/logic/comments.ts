import "server-only";

/**
 * Comments: discussions attached to a record, a change request (or one of its
 * operations / commits), a node itself, or a task. What is said in a task is one
 * flat conversation that also moves the task (`domains/tasks/logic/conversation`).
 *
 * A discussion is a comment plus its replies, one level deep. There is no
 * separate thread or message table: the comment that opened the discussion
 * carries its resolved state, and a message to a teammate is a comment that
 * mentions them. See the Busabase Cloud "universal comments" spec.
 */

import { ORPCError } from "@orpc/server";
import { DueDateSchema, TimeZoneSchema } from "busabase-contract/domains/tasks/due-date";
import type {
  CommentCountVO,
  CommentPermissionsVO,
  CommentSubjectType,
  CommentVO,
  UserRefVO,
} from "busabase-contract/types";
import { and, asc, count, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import {
  getContextActorId,
  getContextIsSpaceManager,
  getContextRestrictedVisibility,
  getContextSpaceId,
  hasContextMemberRoster,
  resolveActorId,
  resolveMemberRoster,
  resolveTeamIdsByActor,
  resolveUserRefs,
} from "../context";
import { getDb } from "../db";
import {
  busabaseChangeRequests,
  busabaseCommentMentions,
  busabaseComments,
  busabaseCommits,
  busabaseNodes,
  busabaseOperations,
  busabaseRecords,
  type CommentMentionPO,
  type CommentPO,
  type CommentSourceMeta,
} from "../db/schema";
import { listTaskReaders, loadVisibleTask } from "../domains/tasks/logic/access";
import { refreshTaskPages } from "../domains/tasks/logic/announce";
import {
  applyCommentToTask,
  assertCanBecomeTask,
  createTasksFromComment,
  tellAboutTaskComment,
  tellMentionedInTask,
  withdrawQuestion,
} from "../domains/tasks/logic/conversation";
import { tellAssigned } from "../domains/tasks/logic/create";
import { findCommentsWaitingFor } from "../domains/waiting/logic/comments";
import { assertAuditSubjectPermission, isAuditVisibilityMiss } from "./audit";
import {
  assertCanWriteAsPerson,
  canWriteAsPerson,
  currentAuthorship,
  findPerson,
} from "./authorship";
import { recordCommentEvent } from "./comment-audit";
import {
  dispatchAgentMentions,
  insertCommentMentions,
  loadCommentMentions,
  mentionMemberIds,
  toCommentMentionVOs,
} from "./comment-mention-store";
import {
  CommentMentionValidationError,
  hasAgentMention,
  type MentionToPlace,
  type NormalizedCommentMention,
  normalizeCommentMentions,
  placeMentions,
} from "./comment-mentions";
import { CURRENT_USER_ID, id, now } from "./kernel";
import { locateComments } from "./mention-inbox";
import { assertNodePermission, assertWorkspacePermission, hasNodePermission } from "./node-acl";
import {
  type AnnouncedComment,
  announceCommentCreated,
  announceCommentMentionsAdded,
  filterActorsWithNodeReadAccess,
  resolveCommentNodeId,
} from "./node-subscriptions";
import { commentVia, toCommentVO } from "./vo";

type Db = Awaited<ReturnType<typeof getDb>>;

/** Matches the delivery policy's cap on how many people one event may reach. */
export const MAX_MENTIONED_MEMBERS = 20;

// ── Schemas ───────────────────────────────────────────────────────────────────

export const commentSubjectInputSchema = z.object({
  subjectType: z.enum(["record", "change_request", "operation", "commit", "node", "task"]),
  subjectId: z.string().min(1),
});

/**
 * One `@` mention. The composer submits a member id and `start`/`end`, UTF-16
 * code unit offsets into `body`; see `./comment-mentions` for why and for the
 * surrogate-pair rule the server enforces on them. An agent or a script may
 * give a name or email and no span; `resolveMentions` fills in the rest.
 */
export const commentMentionInputSchema = z
  .object({
    type: z.enum(["member", "agent"]),
    id: z.string().min(1),
    start: z.number().int().min(0).optional(),
    end: z.number().int().min(0).optional(),
  })
  .refine((mention) => (mention.start === undefined) === (mention.end === undefined), {
    message: "Give both start and end, or neither",
  });

export const createCommentInputSchema = commentSubjectInputSchema.extend({
  authorId: z.string().optional().default(CURRENT_USER_ID),
  body: z.string().trim().min(1),
  mentions: z.array(commentMentionInputSchema).optional().default([]),
  replyToCommentId: z.string().min(1).optional(),
  idempotencyKey: z.string().min(8).max(200).optional(),
  /** Hand it over as a task to each person it mentions. */
  asTask: z
    .object({ dueDate: DueDateSchema.nullable().optional(), timeZone: TimeZoneSchema.optional() })
    .optional(),
});

export const updateCommentInputSchema = z.object({
  commentId: z.string().min(1),
  body: z.string().trim().min(1),
  mentions: z.array(commentMentionInputSchema).optional().default([]),
});

// ── Subject and permissions ───────────────────────────────────────────────────

interface CommentSubjectLinks {
  recordId: string | null;
  changeRequestId: string | null;
  operationId: string | null;
  commitId: string | null;
  nodeId: string | null;
  taskId: string | null;
}

const NO_LINKS: CommentSubjectLinks = {
  recordId: null,
  changeRequestId: null,
  operationId: null,
  commitId: null,
  nodeId: null,
  taskId: null,
};

/** Caller-supplied subjectId doesn't resolve within the current space: a
 *  genuine "not found" client error (it doesn't exist or they can't see it). */
const commentSubjectNotFound = (kind: string, subjectId: string) =>
  new ORPCError("NOT_FOUND", { message: `${kind} not found: ${subjectId}` });

const resolveCommentSubject = async (
  db: Db,
  subjectType: CommentSubjectType,
  subjectId: string,
  spaceId: string,
): Promise<CommentSubjectLinks> => {
  // Loading a task already answers whether the caller may see it.
  if (subjectType === "task") {
    return { ...NO_LINKS, taskId: (await loadVisibleTask(db, subjectId)).id };
  }

  if (subjectType === "node") {
    const [node] = await db
      .select({ id: busabaseNodes.id })
      .from(busabaseNodes)
      .where(and(eq(busabaseNodes.id, subjectId), eq(busabaseNodes.spaceId, spaceId)))
      .limit(1);
    if (!node) {
      throw commentSubjectNotFound("Node", subjectId);
    }
    return { ...NO_LINKS, nodeId: node.id };
  }

  if (subjectType === "record") {
    const [record] = await db
      .select()
      .from(busabaseRecords)
      .where(and(eq(busabaseRecords.id, subjectId), eq(busabaseRecords.spaceId, spaceId)))
      .limit(1);
    if (!record) {
      throw commentSubjectNotFound("Record", subjectId);
    }
    return { ...NO_LINKS, commitId: record.headCommitId, recordId: record.id };
  }

  if (subjectType === "change_request") {
    const [changeRequest] = await db
      .select()
      .from(busabaseChangeRequests)
      .where(
        and(eq(busabaseChangeRequests.id, subjectId), eq(busabaseChangeRequests.spaceId, spaceId)),
      )
      .limit(1);
    if (!changeRequest) {
      throw commentSubjectNotFound("ChangeRequest", subjectId);
    }
    return { ...NO_LINKS, changeRequestId: changeRequest.id };
  }

  if (subjectType === "operation") {
    const [operation] = await db
      .select()
      .from(busabaseOperations)
      .where(and(eq(busabaseOperations.id, subjectId), eq(busabaseOperations.spaceId, spaceId)))
      .limit(1);
    if (!operation) {
      throw commentSubjectNotFound("Operation", subjectId);
    }
    return {
      ...NO_LINKS,
      commitId: operation.headCommitId,
      changeRequestId: operation.changeRequestId,
      operationId: operation.id,
      recordId: operation.targetRecordId ?? operation.mergedRecordId,
    };
  }

  const [commit] = await db
    .select()
    .from(busabaseCommits)
    .where(and(eq(busabaseCommits.id, subjectId), eq(busabaseCommits.spaceId, spaceId)))
    .limit(1);
  if (!commit) {
    throw commentSubjectNotFound("Commit", subjectId);
  }
  return { ...NO_LINKS, commitId: commit.id, operationId: commit.operationId };
};

/** Require that the caller can read the subject. A task was checked when it was loaded. */
const assertSubjectReadable = async (links: CommentSubjectLinks): Promise<void> => {
  if (links.taskId) return;
  if (links.nodeId) await assertNodePermission(links.nodeId, "read");
  else await assertAuditSubjectPermission(links, "read");
};

const hasSubjectPermission = async (
  links: CommentSubjectLinks,
  required: "write" | "manage",
): Promise<boolean> => {
  if (links.taskId) return getContextIsSpaceManager();
  if (links.nodeId) return hasNodePermission(links.nodeId, required);
  try {
    await assertAuditSubjectPermission(links, required);
    return true;
  } catch (error) {
    if (isAuditVisibilityMiss(error)) return false;
    throw error;
  }
};

/**
 * Whether the caller wrote this comment. The open-source local host has one
 * user and injects no actor, while its clients label themselves differently
 * (`local-admin`, `mobile-reviewer` from older apps), so there every comment is that person's.
 */
const isOwnComment = (comment: Pick<CommentPO, "authorId">): boolean => {
  const actorId = getContextActorId();
  return actorId === undefined || actorId === comment.authorId;
};

/** Archived and trashed nodes keep their discussions but take no new comments. */
const assertNodeIsLive = async (db: Db, nodeId: string): Promise<void> => {
  const [live] = await db
    .select({ id: busabaseNodes.id })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.id, nodeId),
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
      ),
    )
    .limit(1);
  if (!live) {
    throw new ORPCError("BAD_REQUEST", {
      message: "This content is archived. Restore it to comment on it",
      data: { reason: "content_archived" },
    });
  }
};

/** Comment in this space whose subject the caller can read, or NOT_FOUND. */
export const loadReadableComment = async (
  db: Db,
  commentId: string,
  options: { includeDeleted?: boolean } = {},
) => {
  const [comment] = await db
    .select()
    .from(busabaseComments)
    .where(
      and(
        eq(busabaseComments.id, commentId),
        eq(busabaseComments.spaceId, getContextSpaceId()),
        options.includeDeleted ? undefined : isNull(busabaseComments.deletedAt),
      ),
    )
    .limit(1);
  if (!comment) throw commentSubjectNotFound("Comment", commentId);
  const links = await resolveCommentSubject(
    db,
    comment.subjectType,
    comment.subjectId,
    getContextSpaceId(),
  );
  await assertSubjectReadable(links);
  return { comment, links };
};

// ── Mentions ──────────────────────────────────────────────────────────────────

/**
 * Spans are validated BEFORE anything is written, and a bad span rejects the
 * whole comment rather than being quietly dropped: a mention the user
 * deliberately made and we silently discarded is the exact "looks like it
 * worked, did nothing" failure mentions exist to end.
 */
const placeMentionsOrThrow = (
  body: string,
  mentions: readonly MentionToPlace[],
): { body: string; mentions: NormalizedCommentMention[] } => {
  try {
    const placed = placeMentions(body, mentions);
    return { body: placed.body, mentions: normalizeCommentMentions(placed.body, placed.mentions) };
  } catch (error) {
    if (error instanceof CommentMentionValidationError) {
      throw new ORPCError("BAD_REQUEST", {
        message: error.message,
        data: { reason: error.reason },
      });
    }
    throw error;
  }
};

/** Members of the space who can open the commented-on content. */
const listReadersOfSubject = async (db: Db, links: CommentSubjectLinks): Promise<UserRefVO[]> => {
  if (links.taskId) return listTaskReaders(await loadVisibleTask(db, links.taskId));
  const roster = await resolveMemberRoster();
  const spaceId = getContextSpaceId();
  const nodeId = links.nodeId ?? (await resolveCommentNodeId(db, spaceId, links));
  // A change request across several nodes has no single node to check against.
  // Mentioning stays open to members there; reading the mention does not (the
  // Inbox re-checks access to the content for every row).
  if (!nodeId) return roster;
  const actorIds = roster.map((member) => member.id);
  const readable = await filterActorsWithNodeReadAccess(db, {
    spaceId,
    nodeId,
    actorIds,
    managerIds: new Set(
      roster
        .filter((member) => member.role === "owner" || member.role === "admin")
        .map((member) => member.id),
    ),
    restrictedVisibility: getContextRestrictedVisibility(),
    teamIdsByActor: await resolveTeamIdsByActor(actorIds),
  });
  return roster.filter((member) => readable.has(member.id));
};

/**
 * Turn what the caller wrote into member ids and spans.
 *
 * People are matched only among those who can open the content, so a caller
 * cannot use this to find out who else is in the space. Two people who fit the
 * name are refused rather than guessed (`findPerson`). Anyone unmatched is left
 * as typed for `assertMembersCanBeMentioned`.
 */
const resolveMentions = async (
  db: Db,
  links: CommentSubjectLinks,
  body: string,
  mentions: readonly z.infer<typeof commentMentionInputSchema>[],
): Promise<{ body: string; mentions: NormalizedCommentMention[] }> => {
  const readers =
    hasContextMemberRoster() && mentions.some((mention) => mention.type === "member")
      ? await listReadersOfSubject(db, links)
      : [];
  const resolved = mentions.map((mention): MentionToPlace => {
    const given = mention.id.trim();
    if (mention.type === "agent") return { ...mention, labels: [given] };
    const person = findPerson(readers, given);
    const name = person?.name?.trim() || person?.email?.trim() || given;
    return { ...mention, id: person?.id ?? given, labels: [name, given, ...name.split(/\s+/)] };
  });
  return placeMentionsOrThrow(body, resolved);
};

/**
 * Refuse to mention someone who would never see it. Naming them in the error is
 * fine: the author chose them from, or typed the id of, their own space.
 */
const assertMembersCanBeMentioned = async (
  db: Db,
  links: CommentSubjectLinks,
  memberIds: readonly string[],
): Promise<void> => {
  const ids = [...new Set(memberIds)];
  if (ids.length > MAX_MENTIONED_MEMBERS) {
    throw new ORPCError("BAD_REQUEST", {
      message: `A comment can mention at most ${MAX_MENTIONED_MEMBERS} people`,
      data: { reason: "too_many_mentions", max: MAX_MENTIONED_MEMBERS },
    });
  }
  // The single-user host has no membership to check against.
  if (ids.length === 0 || !hasContextMemberRoster()) return;
  const readers = new Set((await listReadersOfSubject(db, links)).map((member) => member.id));
  const unreachable = ids.filter((memberId) => !readers.has(memberId));
  if (unreachable.length === 0) return;
  const users = await resolveUserRefs(unreachable);
  const names = unreachable.map((memberId) => users.get(memberId)?.name?.trim() || memberId);
  throw new ORPCError("BAD_REQUEST", {
    message: `These people cannot open this content or are not in this space, so they would not see the comment: ${names.join(", ")}. If you gave a name, check it against their full name or use their email.`,
    data: { reason: "mention_without_access", names },
  });
};

export const memberTargets = (mentions: readonly NormalizedCommentMention[]): string[] =>
  mentions.filter((mention) => mention.type === "member").map((mention) => mention.targetId);

/** Opens a discussion somebody can settle. A task is settled as a whole instead. */
const isDiscussion = (comment: Pick<CommentPO, "rootCommentId" | "taskId">): boolean =>
  !comment.rootCommentId && !comment.taskId;

// ── View objects ──────────────────────────────────────────────────────────────

const toCommentVOs = async (
  db: Db,
  comments: readonly CommentPO[],
  links: CommentSubjectLinks,
): Promise<CommentVO[]> => {
  const mentionsByComment = await loadCommentMentions(
    db,
    comments.map((comment) => comment.id),
  );
  const users = await resolveUserRefs([
    ...comments.flatMap((comment) => [
      comment.authorId,
      ...(comment.resolvedBy ? [comment.resolvedBy] : []),
    ]),
    ...mentionMemberIds([...mentionsByComment.values()].flat()),
  ]);
  const writable = canWriteAsPerson();
  const [canEditContent, canManageContent] = writable
    ? await Promise.all([
        hasSubjectPermission(links, "write"),
        hasSubjectPermission(links, "manage"),
      ])
    : [false, false];
  return comments.map((comment) => {
    const own = writable && isOwnComment(comment);
    const live = !comment.deletedAt;
    const permissions: CommentPermissionsVO = {
      edit: live && own,
      delete: live && (own || canManageContent),
      resolve: isDiscussion(comment) && writable && (own || canEditContent),
      reopen: isDiscussion(comment) && writable,
    };
    return {
      ...toCommentVO(
        comment,
        users,
        toCommentMentionVOs(mentionsByComment.get(comment.id) ?? [], users),
      ),
      permissions,
    };
  });
};

const toSingleCommentVO = async (db: Db, comment: CommentPO, links: CommentSubjectLinks) =>
  (await toCommentVOs(db, [comment], links))[0] as CommentVO;

// ── Reads ─────────────────────────────────────────────────────────────────────

const subjectScope = (input: z.infer<typeof commentSubjectInputSchema>) =>
  and(
    eq(busabaseComments.spaceId, getContextSpaceId()),
    eq(busabaseComments.subjectType, input.subjectType),
    eq(busabaseComments.subjectId, input.subjectId),
  );

/** Resolve the subject and require that the caller can read it. */
const readableSubject = async (input: z.infer<typeof commentSubjectInputSchema>) => {
  const { ensureReady } = await import("./seed");
  await ensureReady();
  const db = await getDb();
  const parsed = commentSubjectInputSchema.parse(input);
  const links = await resolveCommentSubject(
    db,
    parsed.subjectType,
    parsed.subjectId,
    getContextSpaceId(),
  );
  await assertSubjectReadable(links);
  return { db, parsed, links };
};

/**
 * Every comment on one subject, oldest first, flat: `rootCommentId` says which
 * discussion a reply belongs to. A deleted comment is left out unless a live
 * reply still needs it, in which case it stays as an empty placeholder.
 */
export const listComments = async (input: z.infer<typeof commentSubjectInputSchema>) => {
  const { db, parsed, links } = await readableSubject(input);
  const comments = await db
    .select()
    .from(busabaseComments)
    .where(subjectScope(parsed))
    .orderBy(asc(busabaseComments.createdAt), asc(busabaseComments.id));
  const rootsWithReplies = new Set(
    comments.flatMap((comment) =>
      comment.rootCommentId && !comment.deletedAt ? [comment.rootCommentId] : [],
    ),
  );
  const views = await toCommentVOs(
    db,
    comments.filter((comment) => !comment.deletedAt || rootsWithReplies.has(comment.id)),
    links,
  );
  const me = getContextActorId();
  // Most threads do not name the reader, and then there is nothing to look up.
  const namesMe = views.some(({ mentions }) =>
    mentions.some(({ targetId, type }) => type === "member" && targetId === me),
  );
  const waiting =
    me && namesMe
      ? await findCommentsWaitingFor(db, me, subjectScope(parsed) as SQL)
      : new Set<string>();
  return views.map((view) => ({ ...view, waitsForYou: waiting.has(view.id) }));
};

export const countComments = async (
  input: z.infer<typeof commentSubjectInputSchema>,
): Promise<CommentCountVO> => {
  const { db, parsed } = await readableSubject(input);
  const live = isNull(busabaseComments.deletedAt);
  const discussion = sql`coalesce(${busabaseComments.rootCommentId}, ${busabaseComments.id})`;
  const [[total], [resolved], [discussions]] = await Promise.all([
    db
      .select({ value: count() })
      .from(busabaseComments)
      .where(and(subjectScope(parsed), live)),
    db
      .select({ value: count() })
      .from(busabaseComments)
      .where(
        and(
          subjectScope(parsed),
          isNull(busabaseComments.rootCommentId),
          sql`${busabaseComments.resolvedAt} is not null`,
          // Counted only while something in the discussion is still readable,
          // or `unresolved` below would go negative.
          sql`${busabaseComments.id} in (${db
            .select({ id: discussion })
            .from(busabaseComments)
            .where(and(subjectScope(parsed), live))})`,
        ),
      ),
    db
      .select({ value: sql<number>`count(distinct ${discussion})::int` })
      .from(busabaseComments)
      .where(and(subjectScope(parsed), live)),
  ]);
  return {
    total: total?.value ?? 0,
    unresolved: (discussions?.value ?? 0) - (resolved?.value ?? 0),
  };
};

export const listMentionableMembers = async (
  input: z.infer<typeof commentSubjectInputSchema>,
): Promise<UserRefVO[]> => {
  // Not for link holders: this names people, not content.
  assertCanWriteAsPerson("comments");
  const { db, links } = await readableSubject(input);
  return listReadersOfSubject(db, links);
};

// ── Writes ────────────────────────────────────────────────────────────────────

/** The discussion a reply joins. Replying to a reply joins the same discussion. */
const resolveReplyRoot = async (
  db: Db,
  subject: z.infer<typeof commentSubjectInputSchema>,
  replyToCommentId: string,
): Promise<string> => {
  const [target] = await db
    .select({ id: busabaseComments.id, rootCommentId: busabaseComments.rootCommentId })
    .from(busabaseComments)
    .where(
      and(
        subjectScope(subject),
        eq(busabaseComments.id, replyToCommentId),
        isNull(busabaseComments.deletedAt),
      ),
    )
    .limit(1);
  if (!target) throw commentSubjectNotFound("Comment", replyToCommentId);
  return target.rootCommentId ?? target.id;
};

const findByIdempotencyKey = async (db: Db, authorId: string, key: string | undefined) => {
  if (!key) return undefined;
  const [existing] = await db
    .select()
    .from(busabaseComments)
    .where(
      and(
        eq(busabaseComments.spaceId, getContextSpaceId()),
        eq(busabaseComments.authorId, authorId),
        eq(busabaseComments.idempotencyKey, key),
      ),
    )
    .limit(1);
  return existing;
};

/** The first copy of a retried request. The same key on other content is a client bug. */
const replayComment = (
  db: Db,
  comment: CommentPO,
  subject: z.infer<typeof commentSubjectInputSchema>,
  links: CommentSubjectLinks,
): Promise<CommentVO> => {
  if (comment.subjectType !== subject.subjectType || comment.subjectId !== subject.subjectId) {
    throw new ORPCError("CONFLICT", {
      message: "This idempotency key was already used for a comment on other content",
    });
  }
  return toSingleCommentVO(db, comment, links);
};

/** Never throws: the comment is saved, only the notice about it could go wrong. */
const toAnnouncement = async (
  db: Db,
  comment: CommentPO,
  mentions: readonly NormalizedCommentMention[],
): Promise<AnnouncedComment> => {
  const mentionedIds = [...new Set(memberTargets(mentions))].filter(
    (memberId) => memberId !== comment.authorId,
  );
  // A first comment that mentions nobody tells nobody, so it needs no address.
  const tellsSomeone = mentionedIds.length > 0 || comment.rootCommentId !== null;
  const places = tellsSomeone ? await locateComments(db, [comment]).catch(() => null) : null;
  return {
    comment,
    mentionedIds,
    path: places?.get(comment.id)?.href ?? null,
    via: commentVia(comment),
  };
};

/**
 * Everything that can refuse a comment, before anything is written. Apart from
 * `postComment` for a review: its vote must not count when its words are refused.
 *
 * `z.input`, not `z.infer`: `mentions` has `.optional().default([])`, so the
 * inferred OUTPUT type makes it required while callers legitimately omit it.
 * `.parse()` below fills the default in. Matches `createDoc`/`createBase`.
 */
export const checkComment = async (input: z.input<typeof createCommentInputSchema>) => {
  assertCanWriteAsPerson("comments");
  const parsed = createCommentInputSchema.parse(input);
  const { db, links } = await readableSubject(parsed);
  if (links.nodeId) await assertNodeIsLive(db, links.nodeId);
  const { body, mentions } = await resolveMentions(db, links, parsed.body, parsed.mentions);

  // An agent mention reaches a capability the agents router guards at workspace
  // `write`. Commenting itself needs only `read`, so the agent branch asserts
  // the agents floor independently and REJECTS, never silently drops. This is
  // the load-bearing control: the picker hiding agent rows is UI, not
  // authorization.
  if (hasAgentMention(mentions)) {
    if (links.taskId) {
      throw new ORPCError("BAD_REQUEST", {
        message:
          "A task is between people, so it cannot call an agent. Whoever has the task works on it with their own",
        data: { reason: "agent_mention_in_task" },
      });
    }
    assertWorkspacePermission("write");
  }
  if (parsed.asTask) assertCanBecomeTask(parsed, mentions);

  const authorId = resolveActorId(parsed.authorId);
  const checked = { authorId, body, db, links, mentions, parsed };
  const repeated = await findByIdempotencyKey(db, authorId, parsed.idempotencyKey);
  if (repeated) return { ...checked, repeated, rootCommentId: null };

  await assertMembersCanBeMentioned(db, links, memberTargets(mentions));
  // A task is one conversation, so an answer to one of its comments just joins it.
  const rootCommentId =
    parsed.replyToCommentId && !links.taskId
      ? await resolveReplyRoot(db, parsed, parsed.replyToCommentId)
      : null;
  return { ...checked, repeated: null, rootCommentId };
};

/** Save a checked comment, start the agents it mentions and tell the people it is for. */
export const postComment = async (
  checked: Awaited<ReturnType<typeof checkComment>>,
  review?: CommentSourceMeta["review"],
): Promise<CommentVO> => {
  const { authorId, body, db, links, mentions, parsed, repeated, rootCommentId } = checked;
  if (repeated) return replayComment(db, repeated, parsed, links);

  const timestamp = now();
  // One transaction: a comment without its mentions looks sent and reaches nobody.
  const created = await db.transaction(async (tx) => {
    const [comment] = await tx
      .insert(busabaseComments)
      .values({
        id: id("com"),
        subjectType: parsed.subjectType,
        subjectId: parsed.subjectId,
        ...links,
        rootCommentId,
        authorId,
        body,
        sourceMeta: review ? { ...currentAuthorship(), review } : currentAuthorship(),
        idempotencyKey: parsed.idempotencyKey ?? null,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      // Two copies of the same retry racing: the unique index lets one in.
      .onConflictDoNothing()
      .returning();
    if (!comment) return null;
    await recordCommentEvent(tx, "comment.created", comment, timestamp);
    const mentionRows = await insertCommentMentions(tx, {
      commentId: comment.id,
      authorId,
      mentions,
    });
    // A new reply means the matter is not settled after all.
    if (rootCommentId) await setResolved(tx, rootCommentId, null);
    const spoken = links.taskId
      ? await applyCommentToTask(tx, comment, memberTargets(mentions))
      : null;
    const tasks = parsed.asTask
      ? await createTasksFromComment(tx, comment, mentions, parsed.asTask)
      : [];
    return { comment, mentionRows, spoken, tasks };
  });
  if (!created) {
    const winner = await findByIdempotencyKey(db, authorId, parsed.idempotencyKey);
    if (!winner) throw new ORPCError("CONFLICT", { message: "The comment could not be saved" });
    return replayComment(db, winner, parsed, links);
  }
  const { comment, mentionRows, spoken, tasks } = created;

  // Dispatch happens after the comment is committed. It can only move a mention
  // row to `linked`/`failed`; it never rolls back or errors the comment.
  const dispatchedRows = await dispatchAgentMentions(db, {
    commentId: comment.id,
    rootCommentId,
    body,
    authorId,
    spaceId: getContextSpaceId(),
    subjectType: parsed.subjectType,
    subjectId: parsed.subjectId,
    changeRequestId: links.changeRequestId,
    rows: mentionRows,
  });

  // The webhook stays as a PARALLEL, opt-in channel for external subscribers —
  // the internal agent call does not replace it. Its payload names the agents
  // that were mentioned instead of carrying a bare boolean.
  const agentSlugs = dispatchedRows
    .filter((row) => row.targetType === "agent")
    .map((row) => row.targetId);
  if (agentSlugs.length > 0 && links.changeRequestId) {
    const { notifyAgentOfChangeRequest } = await import("./cr-lifecycle");
    notifyAgentOfChangeRequest(links.changeRequestId, "ai_mention", {
      commentId: comment.id,
      agentSlugs,
    });
  }

  // Subscribes the author to the commented node, tells the people mentioned and,
  // for a comment on a Change Request, its participants. After the comment is
  // committed; best-effort, never fails the comment.
  if (spoken) {
    await tellAboutTaskComment(comment, spoken);
  } else {
    // Handed over as a task: they hear about the task, not about the mention as well.
    await announceCommentCreated(await toAnnouncement(db, comment, parsed.asTask ? [] : mentions));
    await tellAssigned(tasks);
  }
  if (spoken || tasks.length > 0) await refreshTaskPages(authorId);

  return toSingleCommentVO(db, comment, links);
};

export const createComment = async (input: z.input<typeof createCommentInputSchema>) =>
  postComment(await checkComment(input));

/**
 * Match the mentions of an edited body to the rows already stored, so that a
 * teammate who has read the mention is not told about it again and an agent
 * that already started keeps its session link.
 */
const planMentionEdit = (
  existing: readonly CommentMentionPO[],
  mentions: readonly NormalizedCommentMention[],
) => {
  const unused = [...existing];
  const kept: { row: CommentMentionPO; mention: NormalizedCommentMention }[] = [];
  const added: NormalizedCommentMention[] = [];
  for (const mention of mentions) {
    const index = unused.findIndex(
      (row) => row.targetType === mention.type && row.targetId === mention.targetId,
    );
    const [row] = index < 0 ? [] : unused.splice(index, 1);
    if (row) kept.push({ row, mention });
    else added.push(mention);
  }
  return { kept, added, removed: unused };
};

export const updateComment = async (input: z.input<typeof updateCommentInputSchema>) => {
  assertCanWriteAsPerson("comments");
  const parsed = updateCommentInputSchema.parse(input);
  const db = await getDb();
  const { comment, links } = await loadReadableComment(db, parsed.commentId);
  if (!isOwnComment(comment)) {
    throw new ORPCError("FORBIDDEN", { message: "Only its author can edit a comment" });
  }
  const { body, mentions } = await resolveMentions(db, links, parsed.body, parsed.mentions);
  const existing = (await loadCommentMentions(db, [comment.id])).get(comment.id) ?? [];
  const plan = planMentionEdit(existing, mentions);
  // Correcting a typo must not start an agent run as a side effect.
  if (hasAgentMention(plan.added)) {
    throw new ORPCError("BAD_REQUEST", {
      message: "An edit cannot call an agent. Post a reply that mentions it instead",
      data: { reason: "agent_mention_in_edit" },
    });
  }
  await assertMembersCanBeMentioned(db, links, memberTargets(plan.added));

  const timestamp = now();
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(busabaseComments)
      .set({ body, editedAt: timestamp, updatedAt: timestamp })
      .where(and(eq(busabaseComments.id, comment.id), isNull(busabaseComments.deletedAt)))
      .returning();
    if (!row) throw commentSubjectNotFound("Comment", comment.id);
    if (row.body !== comment.body) await recordCommentEvent(tx, "comment.edited", row, timestamp);
    if (plan.removed.length > 0) {
      await tx.delete(busabaseCommentMentions).where(
        inArray(
          busabaseCommentMentions.id,
          plan.removed.map((mention) => mention.id),
        ),
      );
    }
    for (const { row: mentionRow, mention } of plan.kept) {
      await tx
        .update(busabaseCommentMentions)
        .set({ startOffset: mention.start, endOffset: mention.end })
        .where(eq(busabaseCommentMentions.id, mentionRow.id));
    }
    await insertCommentMentions(tx, {
      commentId: comment.id,
      authorId: comment.authorId,
      mentions: plan.added,
    });
    return row;
  });
  if (plan.added.length > 0) {
    if (links.taskId) await tellMentionedInTask(db, updated, memberTargets(plan.added));
    else await announceCommentMentionsAdded(await toAnnouncement(db, updated, plan.added));
  }
  return toSingleCommentVO(db, updated, links);
};

/**
 * Deleting removes what was written: the text and the mentions are gone, also
 * from the Inbox of whoever was mentioned. The row itself stays so replies keep
 * a discussion to belong to.
 */
export const deleteComment = async (input: { commentId: string }) => {
  assertCanWriteAsPerson("comments");
  const db = await getDb();
  const { comment, links } = await loadReadableComment(db, input.commentId);
  if (!isOwnComment(comment) && !(await hasSubjectPermission(links, "manage"))) {
    throw new ORPCError("FORBIDDEN", {
      message: "Only its author or someone who manages this content can delete a comment",
    });
  }
  const timestamp = now();
  await db.transaction(async (tx) => {
    const mentioned = await tx
      .delete(busabaseCommentMentions)
      .where(eq(busabaseCommentMentions.commentId, comment.id))
      .returning();
    const [deleted] = await tx
      .update(busabaseComments)
      .set({ body: "", deletedAt: timestamp, updatedAt: timestamp })
      .where(and(eq(busabaseComments.id, comment.id), isNull(busabaseComments.deletedAt)))
      .returning();
    if (deleted) await recordCommentEvent(tx, "comment.deleted", deleted, timestamp);
    if (links.taskId) {
      const people = mentioned.filter(({ targetType }) => targetType === "member");
      await withdrawQuestion(
        tx,
        comment,
        people.map(({ targetId }) => targetId),
        timestamp,
      );
    }
  });
  return { commentId: comment.id };
};

const setResolved = async (
  db: Pick<Db, "update">,
  rootCommentId: string,
  resolved: { at: Date; by: string } | null,
): Promise<CommentPO | undefined> => {
  const [row] = await db
    .update(busabaseComments)
    .set({ resolvedAt: resolved?.at ?? null, resolvedBy: resolved?.by ?? null })
    .where(eq(busabaseComments.id, rootCommentId))
    .returning();
  return row;
};

/**
 * The comment that opened a discussion. Unlike other writes this accepts a
 * deleted one: its replies are still a discussion somebody has to close.
 */
const loadDiscussion = async (db: Db, commentId: string) => {
  const { comment: root, links } = await loadReadableComment(db, commentId, {
    includeDeleted: true,
  });
  if (root.taskId) {
    throw new ORPCError("BAD_REQUEST", {
      message: "What is said in a task has no resolved state. Finish the task itself instead",
      data: { reason: "not_a_discussion", taskId: root.taskId },
    });
  }
  if (root.rootCommentId) {
    throw new ORPCError("BAD_REQUEST", {
      message: "A reply has no resolved state. Use the comment that opened the discussion",
      data: { reason: "not_a_discussion", rootCommentId: root.rootCommentId },
    });
  }
  return { root, links };
};

/** As `setResolved`, by somebody's own decision instead of along with a reply. */
const changeResolved = (
  db: Db,
  action: "comment.resolved" | "comment.reopened",
  root: CommentPO,
  resolved: { at: Date; by: string } | null,
) =>
  db.transaction(async (tx) => {
    const row = await setResolved(tx, root.id, resolved);
    if (row) await recordCommentEvent(tx, action, row, resolved?.at);
    return row;
  });

export const resolveComment = async (input: { commentId: string }) => {
  assertCanWriteAsPerson("comments");
  const db = await getDb();
  const { root, links } = await loadDiscussion(db, input.commentId);
  if (!isOwnComment(root) && !(await hasSubjectPermission(links, "write"))) {
    throw new ORPCError("FORBIDDEN", {
      message:
        "Only the person who opened the discussion or someone who can edit this content can resolve it",
    });
  }
  // Keep the first resolver if two people press the button.
  const row = root.resolvedAt
    ? root
    : await changeResolved(db, "comment.resolved", root, {
        at: now(),
        by: resolveActorId(CURRENT_USER_ID),
      });
  return toSingleCommentVO(db, row ?? root, links);
};

export const reopenComment = async (input: { commentId: string }) => {
  assertCanWriteAsPerson("comments");
  const db = await getDb();
  const { root, links } = await loadDiscussion(db, input.commentId);
  const row = root.resolvedAt ? await changeResolved(db, "comment.reopened", root, null) : root;
  return toSingleCommentVO(db, row ?? root, links);
};
