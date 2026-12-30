import "server-only";

/**
 * Workflows that failed and have not worked since, for whoever started that run
 * and whoever made the workflow: the two the failure mail goes to.
 *
 * One thing per workflow, however often it failed, and as old as its first failure:
 * one that fails every morning would otherwise be the newest thing on the list for
 * ever, below everything else. It is dealt with once a run started after it gets
 * through (one that was already on its way proves nothing: runs of one change start
 * together, and one may wait for days), and nobody is asked about it for longer than
 * a week after it last failed. A run started again from where it failed stands for
 * the old one: it is on its way, and comes back by itself if it fails too.
 */

import { and, desc, eq, gt, gte, isNull, min, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getContextSpaceId } from "../../../context";
import { busabaseNodes } from "../../../db/schema";
import { now } from "../../../logic/kernel";
import { hasNodePermission } from "../../../logic/node-acl";
import { busabaseWorkflowRuns } from "../../workflow/schema/workflow-runs";
import { DAY_MS, type Db, MAX_PER_KIND, type WaitingEntry, type WaitingText } from "./types";

const FAILED_WITHIN_DAYS = 7;
/** Enough of the reason to know what it is about; the run has the rest. */
const REASON_CHARS = 200;

const shorten = (reason: string): string =>
  reason.length > REASON_CHARS ? `${reason.slice(0, REASON_CHARS)}…` : reason;

const failed = alias(busabaseWorkflowRuns, "failed_run");
const worked = alias(busabaseWorkflowRuns, "worked_run");

/** The newest failure of each workflow that is this person's business. */
const newestFailures = (db: Db, me: string) =>
  db
    .selectDistinctOn([busabaseWorkflowRuns.workflowNodeId], {
      id: busabaseWorkflowRuns.id,
      spaceId: busabaseWorkflowRuns.spaceId,
      nodeId: busabaseWorkflowRuns.workflowNodeId,
      name: busabaseNodes.name,
      slug: busabaseNodes.slug,
      reason: busabaseWorkflowRuns.error,
      // When it failed: a finished run does not change any more.
      at: busabaseWorkflowRuns.updatedAt,
      retriedAs: sql<string | null>`${busabaseWorkflowRuns.payload} ->> 'retriedAs'`.as(
        "retried_as",
      ),
    })
    .from(busabaseWorkflowRuns)
    .innerJoin(busabaseNodes, eq(busabaseNodes.id, busabaseWorkflowRuns.workflowNodeId))
    .where(
      and(
        eq(busabaseWorkflowRuns.spaceId, getContextSpaceId()),
        eq(busabaseWorkflowRuns.status, "failed"),
        gt(busabaseWorkflowRuns.updatedAt, new Date(now().getTime() - FAILED_WITHIN_DAYS * DAY_MS)),
        or(eq(busabaseWorkflowRuns.startedBy, me), eq(busabaseNodes.createdBy, me)),
        isNull(busabaseNodes.archivedAt),
        isNull(busabaseNodes.deletedAt),
      ),
    )
    .orderBy(
      busabaseWorkflowRuns.workflowNodeId,
      desc(busabaseWorkflowRuns.updatedAt),
      // Runs of one change can fail in the same instant.
      desc(busabaseWorkflowRuns.id),
    )
    .as("newest");

export const loadWorkflowFailures = async (db: Db, me: string): Promise<WaitingEntry[]> => {
  const newest = newestFailures(db, me);
  const workedRuns = and(
    eq(worked.spaceId, newest.spaceId),
    eq(worked.workflowNodeId, newest.nodeId),
    eq(worked.status, "completed"),
  );
  const lastWorked = db
    .select({ at: worked.startedAt })
    .from(worked)
    .where(workedRuns)
    .orderBy(desc(worked.startedAt))
    .limit(1);
  // The first failure that no run has made up for. This one is such a failure,
  // so there always is one.
  const failingSince = db
    .select({ at: min(failed.updatedAt) })
    .from(failed)
    .where(
      and(
        eq(failed.spaceId, newest.spaceId),
        eq(failed.workflowNodeId, newest.nodeId),
        eq(failed.status, "failed"),
        gte(failed.updatedAt, sql`coalesce((${lastWorked}), '-infinity'::timestamp)`),
      ),
    );
  const rows = await db
    .select({
      id: newest.id,
      nodeId: newest.nodeId,
      name: newest.name,
      slug: newest.slug,
      reason: newest.reason,
      since: sql`coalesce((${failingSince}), ${newest.at})`.mapWith(busabaseWorkflowRuns.updatedAt),
    })
    .from(newest)
    .where(
      and(
        // Started again already: that run says how it went.
        isNull(newest.retriedAs),
        notExists(
          db
            .select({ id: worked.id })
            .from(worked)
            .where(and(workedRuns, gt(worked.startedAt, newest.at))),
        ),
      ),
    )
    .orderBy(desc(newest.at))
    .limit(MAX_PER_KIND);
  // Nothing they could do about one they may not change (any more).
  const allowed = await Promise.all(rows.map(({ nodeId }) => hasNodePermission(nodeId, "write")));
  const failures = rows.filter((_, index) => allowed[index]);

  const describe: WaitingEntry["describe"] = async (_db, ids) => {
    const shown = new Set(ids);
    return new Map(
      failures
        .filter(({ id }) => shown.has(id))
        .map(({ id, name, reason, slug }): [string, WaitingText] => [
          id,
          {
            what: "A workflow failed and has not worked since.",
            from: null,
            via: null,
            text: reason ? shorten(reason) : null,
            place: name,
            dueAt: null,
            href: `/workflow/${encodeURIComponent(slug)}#failed-${id}`,
            agentMay:
              "Find out why (workflows.get with this id as runId) and work out what would fix it.",
            askFirst: "Changing the workflow, or running it again (workflows.retry).",
            comment: null,
            task: null,
          },
        ]),
    );
  };
  return failures.map(({ id, since }) => ({
    kind: "workflow_failure",
    id,
    personId: null,
    since,
    urgent: false,
    describe,
  }));
};
