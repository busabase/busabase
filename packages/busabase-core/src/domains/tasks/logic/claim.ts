import "server-only";

/** An agent takes a task, so that a second one of the same person leaves it alone. */

import { ORPCError } from "@orpc/server";
import {
  type ClaimTaskInput,
  ClaimTaskInputSchema,
  type TaskClaimVO,
} from "busabase-contract/domains/tasks/types";
import { and, eq, inArray, isNull, lt, or } from "drizzle-orm";
import { insertAuditEvent } from "../../../logic/audit-writer";
import { assertCanWriteAsPerson, currentAuthorship } from "../../../logic/authorship";
import { id, now } from "../../../logic/kernel";
import { busabaseTasks } from "../schema/tasks";
import {
  assertOpen,
  conflict,
  type Db,
  forbidden,
  loadVisibleTask,
  myId,
  nobodyHasIt,
  ready,
} from "./access";
import { refreshTaskPages } from "./announce";
import { activeClaim } from "./turn";
import { toTaskVO } from "./view";

const claimerName = (): string => {
  const authorship = currentAuthorship();
  return authorship?.agent?.name ?? authorship?.apiKeyName ?? "agent";
};

export const claimTask = async (db: Db, input: ClaimTaskInput): Promise<TaskClaimVO> => {
  assertCanWriteAsPerson("tasks");
  await ready();
  const { taskId, claimId, minutes, release } = ClaimTaskInputSchema.parse(input);
  const task = await loadVisibleTask(db, taskId);
  const at = now();
  if (release) {
    if (!claimId) throw new ORPCError("BAD_REQUEST", { message: "Release needs the claimId" });
    const released = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(busabaseTasks)
        .set({ claimedBy: null, claimId: null, claimExpiresAt: null, updatedAt: at })
        .where(and(eq(busabaseTasks.id, task.id), eq(busabaseTasks.claimId, claimId)))
        .returning();
      if (row) {
        await insertAuditEvent(
          tx,
          {
            action: "task.released",
            actorId: myId(),
            taskId: task.id,
            metadata: { by: task.claimedBy },
          },
          at,
        );
      }
      return row;
    });
    await refreshTaskPages(myId());
    return { task: await toTaskVO(db, released ?? task), claimId: null };
  }
  assertOpen(task);
  if (task.assigneeId === null) throw nobodyHasIt();
  if (task.assigneeId !== myId()) {
    throw forbidden("Only an agent of the person who has the task can take it");
  }
  // One statement decides: of two agents asking at once, only one changes the row.
  const newClaimId = claimId ?? id("tcl");
  const claimed = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(busabaseTasks)
      .set({
        claimedBy: claimerName(),
        claimId: newClaimId,
        claimExpiresAt: new Date(at.getTime() + minutes * 60_000),
        status: "in_progress",
        updatedAt: at,
      })
      .where(
        and(
          eq(busabaseTasks.id, task.id),
          eq(busabaseTasks.assigneeId, myId()),
          inArray(busabaseTasks.status, ["open", "in_progress"]),
          or(
            isNull(busabaseTasks.claimExpiresAt),
            lt(busabaseTasks.claimExpiresAt, at),
            claimId ? eq(busabaseTasks.claimId, claimId) : undefined,
          ),
        ),
      )
      .returning();
    // Asking for more time is not news.
    if (row && task.claimId !== newClaimId) {
      await insertAuditEvent(
        tx,
        {
          action: "task.claimed",
          actorId: myId(),
          taskId: task.id,
          metadata: { by: row.claimedBy },
        },
        at,
      );
    }
    return row;
  });
  if (claimed) {
    await refreshTaskPages(myId());
    return { task: await toTaskVO(db, claimed), claimId: newClaimId };
  }
  const current = await loadVisibleTask(db, taskId);
  const other = activeClaim(current, at);
  if (other) {
    throw conflict(
      `${other.by} is already working on this task. Leave it to them, or look again after ${other.expiresAt.toISOString()}`,
      "already_claimed",
      { by: other.by, expiresAt: other.expiresAt.toISOString() },
    );
  }
  throw conflict("This task waits for somebody else right now", "not_your_turn");
};
