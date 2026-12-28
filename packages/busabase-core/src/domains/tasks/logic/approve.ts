import "server-only";

/** The yes that puts into effect what an agent prepared. */

import type { ApproveTaskInput, TaskVO } from "busabase-contract/domains/tasks/types";
import { inArray } from "drizzle-orm";
import { runWithContextTask } from "../../../context";
import { busabaseChangeRequests } from "../../../db/schema";
import { insertAuditEvent } from "../../../logic/audit";
import { assertCanWriteAsPerson } from "../../../logic/authorship";
import { now } from "../../../logic/kernel";
import {
  assertOpen,
  assigneeOf,
  conflict,
  type Db,
  forbidden,
  loadVisibleTask,
  lockTask,
  myId,
  ready,
} from "./access";
import { refreshTaskPages } from "./announce";
import { assertPersonSawDrafts } from "./ask-first";
import { changesOpenTo } from "./drafts";
import {
  CANNOT_OPEN_IT,
  discardForCancel,
  discardHeldDrafts,
  loadUndecidedChanges,
  saveTask,
} from "./finish";
import { awaitReview, isClosed, markKnown, returnToAssignee, waitsForReview } from "./turn";
import { coveredByYes, isSentBack, toTaskVO, unknownPerson, versionOfDrafts } from "./view";

/**
 * The assignee says yes: what was prepared takes effect, or goes to a reviewer
 * where they may not change that content themselves. What they sent back is not
 * part of a yes to the rest; when there is nothing else, they take it after all.
 */
export const approveTask = async (db: Db, input: ApproveTaskInput): Promise<TaskVO> => {
  assertCanWriteAsPerson("tasks");
  await ready();
  // Outside any task context: nothing that takes effect here is a draft again.
  return runWithContextTask(undefined, async () => {
    const me = myId();
    await loadVisibleTask(db, input.taskId);
    const { applyApprovedDraft, holdDraftsAgain, releaseDrafts } = await import(
      "../../../logic/cr-lifecycle"
    );
    const at = now();
    // One yes at a time, and none against a cancel: whoever comes second finds
    // the task closed or nothing left to say yes to.
    const approved = await db.transaction(async (tx) => {
      const task = await lockTask(tx, input.taskId);
      assertOpen(task);
      // Locked: a rework at the same moment is either seen here or comes too late.
      const held = (await loadUndecidedChanges(tx, task.id).for("no key update")).filter(
        (change) => change.heldFor,
      );
      if (held.length === 0) {
        if (waitsForReview(task)) return [];
        throw conflict("Nothing was prepared for this task that waits for a yes", "no_drafts");
      }
      if (held.some((change) => change.heldFor !== me)) {
        throw forbidden("Only the person who has the task can say yes to its drafts");
      }
      assertPersonSawDrafts(input);
      if (input.draftsVersion !== undefined && input.draftsVersion !== versionOfDrafts(held)) {
        throw conflict(
          "The drafts are not the ones that were shown: one was added, reworked or sent back since. Nothing took effect. Show the user what they change now",
          "drafts_changed",
        );
      }
      const covered = coveredByYes(held);
      // The same yes sent twice must not reach what it left out the first time.
      if (input.draftsVersion === undefined && covered.every(({ status }) => isSentBack(status))) {
        throw conflict(
          "What is left was sent back and waits to be reworked. If the user wants it as it is after all, say so with draftsVersion from tasks.get",
          "only_sent_back",
        );
      }
      const isLast = covered.length === held.length;
      const released = await releaseDrafts(
        tx,
        covered.map((change) => change.id),
        me,
      );
      await saveTask(tx, task.id, isLast ? awaitReview(task, at) : markKnown(task, me, at), at);
      await insertAuditEvent(tx as unknown as Db, {
        action: "task.draft_approved",
        actorId: me,
        taskId: task.id,
        metadata: { changeRequestIds: released.map((change) => change.id) },
      });
      return released;
    });
    let applied = 0;
    try {
      for (const change of approved) {
        await applyApprovedDraft(change);
        applied += 1;
      }
    } catch (error) {
      const notApplied = approved.slice(applied).map((change) => change.id);
      // Handed over meanwhile: they decide about it now, where they can open it.
      const assigneeId = await assigneeOf(db, input.taskId);
      const theirs =
        assigneeId && assigneeId !== me
          ? await changesOpenTo(notApplied, unknownPerson(assigneeId))
          : notApplied;
      const lost = notApplied.filter((changeRequestId) => !theirs.includes(changeRequestId));
      const isCalledOff = await db.transaction(async (tx) => {
        const task = await lockTask(tx, input.taskId);
        await holdDraftsAgain(tx, notApplied, task.assigneeId ?? me);
        if (lost.length > 0) {
          await discardHeldDrafts(tx, task.id, now(), {
            why: CANNOT_OPEN_IT,
            which: inArray(busabaseChangeRequests.id, lost),
          });
        }
        // Called off meanwhile: what did not take effect goes with it.
        if (isClosed(task)) await discardForCancel(tx, task, now());
        else await saveTask(tx, task.id, returnToAssignee(task, now(), me), now());
        return isClosed(task);
      });
      await refreshTaskPages(me);
      if (isCalledOff && applied === 0) {
        throw conflict("This task was called off meanwhile. Nothing took effect", "task_closed");
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw conflict(
        `${applied} of ${approved.length} drafts took effect. The next one could not: ${reason}. Look at what the content is now and prepare that one again.`,
        "draft_not_applied",
        { applied, changeRequestId: approved[applied]?.id },
      );
    }
    await refreshTaskPages(me);
    return toTaskVO(db, await loadVisibleTask(db, input.taskId));
  });
};
