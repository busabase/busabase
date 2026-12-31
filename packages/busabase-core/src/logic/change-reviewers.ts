import "server-only";

/**
 * Who a change waits for, as on a GitHub pull request:
 *
 * 1. whoever was asked on the change itself;
 * 2. else the default of its content, or of the nearest folder above that has one.
 *    Looked up when read, so that a default also covers what is open already;
 * 3. else, when it was made for a task, whoever asked for that task;
 * 4. else whoever proposed it through their agent, or has it approved and unmerged;
 * 5. else nobody, and whoever may approve can take it.
 *
 * A person who left the space, or a group that is gone, counts as not asked. Being
 * asked gives no access: who may approve is decided in `cr-lifecycle.ts` alone.
 */

import { ORPCError } from "@orpc/server";
import type {
  ReviewerVO,
  SetChangeReviewerInput,
  SetNodeReviewerInput,
} from "busabase-contract/domains/reviewers/types";
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import {
  getContextSpaceId,
  hasContextMemberRoster,
  resolveActorId,
  resolveContextTeamList,
  resolveMemberRoster,
  resolveUserRefs,
} from "../context";
import { getDb } from "../db";
import { busabaseChangeRequests, busabaseNodes } from "../db/schema";
import {
  resolvePerson,
  resolveTeam,
  whoCannotOpen,
  whyNotTeam,
} from "../domains/tasks/logic/access";
import { busabaseTasks } from "../domains/tasks/schema/tasks";
import { insertAuditEvent } from "./audit-writer";
import { canApproveChangeRequest } from "./cr-lifecycle";
import { now } from "./kernel";
import { assertNodePermission, assertNodeVisible, hasNodePermission } from "./node-acl";
import { nearestAbove, resolveChangeRequestTarget } from "./node-subscriptions";
import { isAgentChannelSql } from "./provenance-channel";
import { ensureReady } from "./seed";

type Db = Awaited<ReturnType<typeof getDb>>;

export interface Reviewer {
  personId: string | null;
  teamId: string | null;
  by: "asked" | "default" | "task" | "proposer";
  /** Where the default was set. */
  nodeId: string | null;
}

export interface ReviewedChange {
  id: string;
  status: string;
  submittedBy: string;
  nodeId: string;
  reviewerId: string | null;
  reviewerTeamId: string | null;
  byAgent: boolean;
  /** Who asked for the task it was made for. */
  requesterId: string | null;
}

/** Asked by name or by a default, not only the likeliest person. */
export const isAsked = ({ by }: Reviewer): boolean => by === "asked" || by === "default";

/** For a select on change requests, as `ReviewedChange` needs it. */
export const reviewerColumns = (db: Db) => ({
  reviewerId: busabaseChangeRequests.reviewerId,
  reviewerTeamId: busabaseChangeRequests.reviewerTeamId,
  byAgent: sql<boolean>`${isAgentChannelSql}`,
  requesterId: sql<string | null>`(${db
    .select({ id: busabaseTasks.requesterId })
    .from(busabaseTasks)
    .where(eq(busabaseTasks.id, busabaseChangeRequests.taskId))})`,
});

const loadDefaults = async (db: Db, spaceId: string) => {
  const rows = await db
    .select({
      nodeId: busabaseNodes.id,
      personId: busabaseNodes.defaultReviewerId,
      teamId: busabaseNodes.defaultReviewerTeamId,
    })
    .from(busabaseNodes)
    .where(
      and(
        eq(busabaseNodes.spaceId, spaceId),
        or(
          isNotNull(busabaseNodes.defaultReviewerId),
          isNotNull(busabaseNodes.defaultReviewerTeamId),
        ),
      ),
    );
  return rows;
};

/** Leaves out who is no longer here; a host without members has nobody to compare with. */
const loadPresence = async () => {
  if (!hasContextMemberRoster()) return () => true;
  const [people, teams] = await Promise.all([resolveMemberRoster(), resolveContextTeamList()]);
  const here = new Set([...people, ...teams].map(({ id }) => id));
  return (id: string | null) => id !== null && here.has(id);
};

/** The reviewer of each change; one that nobody has is not in the result. */
export const resolveReviewers = async (
  db: Db,
  changes: readonly ReviewedChange[],
): Promise<Map<string, Reviewer>> => {
  if (changes.length === 0) return new Map();
  const spaceId = getContextSpaceId();
  const [isHere, rows] = await Promise.all([loadPresence(), loadDefaults(db, spaceId)]);
  const present = (personId: string | null, teamId: string | null) => {
    const person = personId && isHere(personId) ? personId : null;
    const team = teamId && isHere(teamId) ? teamId : null;
    return person || team ? { personId: person, teamId: team } : null;
  };
  const said = new Map(
    rows.flatMap(({ nodeId, personId, teamId }) => {
      const who = present(personId, teamId);
      return who ? [[nodeId, { ...who, nodeId, by: "default" as const }] as const] : [];
    }),
  );
  const defaults = await nearestAbove(
    db,
    spaceId,
    changes.map(({ nodeId }) => nodeId),
    said,
  );
  return new Map(
    changes.flatMap((change): [string, Reviewer][] => {
      const asked = present(change.reviewerId, change.reviewerTeamId);
      if (asked) return [[change.id, { ...asked, by: "asked", nodeId: null }]];
      const standard = defaults.get(change.nodeId);
      // Nobody reviews what they wrote by hand themselves.
      if (standard && (change.byAgent || standard.personId !== change.submittedBy)) {
        return [[change.id, standard]];
      }
      const requester =
        change.requesterId !== change.submittedBy ? present(change.requesterId, null) : null;
      if (requester) return [[change.id, { ...requester, by: "task", nodeId: null }]];
      const isTheirs = change.byAgent || change.status === "approved";
      const proposer = isTheirs ? present(change.submittedBy, null) : null;
      return proposer ? [[change.id, { ...proposer, by: "proposer", nodeId: null }]] : [];
    }),
  );
};

/** Everybody behind a reviewer: the person, or who is in the group while nobody took it. */
export const peopleOf = async ({ personId, teamId }: Reviewer): Promise<string[]> => {
  if (personId) return [personId];
  const team = (await resolveContextTeamList()).find(({ id }) => id === teamId);
  return [...(team?.memberIds ?? [])];
};

const loadChange = async (db: Db, changeRequestId: string) => {
  const spaceId = getContextSpaceId();
  const [row] = await db
    .select({
      id: busabaseChangeRequests.id,
      status: busabaseChangeRequests.status,
      submittedBy: busabaseChangeRequests.submittedBy,
      heldFor: busabaseChangeRequests.heldFor,
      ...reviewerColumns(db),
    })
    .from(busabaseChangeRequests)
    .where(
      and(
        eq(busabaseChangeRequests.id, changeRequestId),
        eq(busabaseChangeRequests.spaceId, spaceId),
      ),
    );
  const target = row && (await resolveChangeRequestTarget(db, spaceId, changeRequestId));
  if (!row || !target?.nodeId) {
    throw new ORPCError("NOT_FOUND", { message: `Change request not found: ${changeRequestId}` });
  }
  return { ...row, nodeId: target.nodeId };
};

/** Who hears that a change waits: the people asked for it, or null when nobody in particular is. */
export const whoIsAsked = async (db: Db, changeRequestId: string): Promise<string[] | null> => {
  const change = await loadChange(db, changeRequestId);
  const reviewer = (await resolveReviewers(db, [change])).get(change.id);
  // Without a named reviewer everybody who follows the content is told, as ever.
  if (!reviewer || !isAsked(reviewer)) return null;
  return peopleOf(reviewer);
};

const toVO = async (
  db: Db,
  reviewer: Reviewer | undefined,
  contentId: string,
  { canChange, canTake }: Pick<ReviewerVO, "canChange" | "canTake">,
): Promise<ReviewerVO> => {
  const { by = null, nodeId = null, personId = null, teamId = null } = reviewer ?? {};
  const [people, teams, places] = await Promise.all([
    resolveUserRefs([personId]),
    teamId ? resolveContextTeamList() : [],
    db
      .select({ id: busabaseNodes.id, name: busabaseNodes.name })
      .from(busabaseNodes)
      .where(inArray(busabaseNodes.id, [contentId, ...(nodeId ? [nodeId] : [])])),
  ]);
  const team = teams.find(({ id }) => id === teamId);
  const from = places.find(({ id }) => id === nodeId);
  return {
    person: personId
      ? (people.get(personId) ?? { id: personId, name: null, email: null, image: null })
      : null,
    team: team ? { id: team.id, name: team.name } : null,
    by,
    // A folder the caller cannot open keeps its name to itself.
    from: from && (await hasNodePermission(from.id, "read")) ? from : null,
    content: places.find(({ id }) => id === contentId) ?? null,
    canChange,
    canTake,
  };
};

const describeChange = async (db: Db, change: Awaited<ReturnType<typeof loadChange>>) => {
  const me = resolveActorId("local-user");
  const mayApprove = await canApproveChangeRequest(change.id);
  const isOpen = ["in_review", "changes_requested", "approved"].includes(change.status);
  const reviewer = (await resolveReviewers(db, [change])).get(change.id);
  const canChange = isOpen && !change.heldFor && (mayApprove || change.submittedBy === me);
  return toVO(db, reviewer, change.nodeId, {
    canChange,
    canTake: canChange && mayApprove && reviewer?.personId !== me,
  });
};

export const getChangeReviewer = async (changeRequestId: string): Promise<ReviewerVO> => {
  await ensureReady();
  const db = await getDb();
  const change = await loadChange(db, changeRequestId);
  await assertNodeVisible(change.nodeId);
  return describeChange(db, change);
};

/** The person or group that is meant, checked: they must be able to open the content. */
const resolveAsked = async (
  { reviewer, team }: { reviewer?: string | null; team?: string },
  nodeId: string,
): Promise<{ personId: string | null; teamId: string | null }> => {
  if (team) {
    const group = await resolveTeam(team);
    const problem = await whyNotTeam(group, nodeId);
    if (problem) throw problem;
    return { personId: null, teamId: group.id };
  }
  // A command line cannot say null.
  if (!reviewer || reviewer === "none") return { personId: null, teamId: null };
  const person = await resolvePerson(reviewer);
  const problem = await whoCannotOpen(nodeId, [person]);
  if (problem) throw problem;
  return { personId: person.id, teamId: null };
};

export const setChangeReviewer = async (input: SetChangeReviewerInput): Promise<ReviewerVO> => {
  await ensureReady();
  const db = await getDb();
  const change = await loadChange(db, input.changeRequestId);
  await assertNodeVisible(change.nodeId);
  const { canChange, canTake } = await describeChange(db, change);
  if (!canChange || (input.take && !canTake)) {
    throw new ORPCError("FORBIDDEN", {
      message: change.heldFor
        ? "This change is a draft of a task. It waits for the person who has the task."
        : "Only whoever proposed an open change, or may approve it, can say who reviews it.",
    });
  }
  const me = resolveActorId("local-user");
  const asked = input.take
    ? { personId: me, teamId: change.reviewerTeamId }
    : await resolveAsked(input, change.nodeId);
  // Something happened to it: whoever is asked has the full 30 days to look.
  await db.transaction(async (tx) => {
    await tx
      .update(busabaseChangeRequests)
      .set({ reviewerId: asked.personId, reviewerTeamId: asked.teamId, updatedAt: now() })
      .where(eq(busabaseChangeRequests.id, change.id));
    if (change.reviewerId === asked.personId && change.reviewerTeamId === asked.teamId) return;
    await insertAuditEvent(tx, {
      action: "change_request.reviewer_updated",
      actorId: me,
      changeRequestId: change.id,
      metadata: { reviewerId: asked.personId, reviewerTeamId: asked.teamId },
    });
  });
  const after = { ...change, reviewerId: asked.personId, reviewerTeamId: asked.teamId };
  if (!input.take && (asked.personId || asked.teamId)) {
    const { announceReviewerAsked } = await import("./node-subscriptions");
    await announceReviewerAsked({ changeRequestId: change.id, nodeId: change.nodeId, actorId: me });
  }
  return describeChange(db, after);
};

const describeNode = async (db: Db, nodeId: string): Promise<ReviewerVO> => {
  const spaceId = getContextSpaceId();
  const [isHere, rows] = await Promise.all([loadPresence(), loadDefaults(db, spaceId)]);
  const said = new Map(
    rows
      .filter(({ personId, teamId }) => isHere(personId ?? teamId))
      .map((row) => [row.nodeId, { ...row, by: "default" as const }]),
  );
  const found = (await nearestAbove(db, spaceId, [nodeId], said)).get(nodeId);
  return toVO(db, found, nodeId, {
    canChange: await hasNodePermission(nodeId, "write"),
    canTake: false,
  });
};

export const getNodeReviewer = async (nodeId: string): Promise<ReviewerVO> => {
  await ensureReady();
  await assertNodeVisible(nodeId);
  return describeNode(await getDb(), nodeId);
};

export const setNodeReviewer = async (input: SetNodeReviewerInput): Promise<ReviewerVO> => {
  await ensureReady();
  await assertNodeVisible(input.nodeId);
  await assertNodePermission(input.nodeId, "write", resolveActorId("local-user"));
  const db = await getDb();
  const asked = await resolveAsked(input, input.nodeId);
  await db.transaction(async (tx) => {
    const thisNode = and(
      eq(busabaseNodes.id, input.nodeId),
      eq(busabaseNodes.spaceId, getContextSpaceId()),
    );
    const [before] = await tx
      .select({
        personId: busabaseNodes.defaultReviewerId,
        teamId: busabaseNodes.defaultReviewerTeamId,
      })
      .from(busabaseNodes)
      .where(thisNode)
      .for("update");
    if (!before || (before.personId === asked.personId && before.teamId === asked.teamId)) return;
    await tx
      .update(busabaseNodes)
      .set({ defaultReviewerId: asked.personId, defaultReviewerTeamId: asked.teamId })
      .where(thisNode);
    await insertAuditEvent(tx, {
      action: "node.reviewer_updated",
      nodeId: input.nodeId,
      metadata: { reviewerId: asked.personId, reviewerTeamId: asked.teamId },
    });
  });
  return describeNode(db, input.nodeId);
};
