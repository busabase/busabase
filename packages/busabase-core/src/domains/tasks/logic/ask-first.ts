import "server-only";

/**
 * What reaches other people or takes effect needs a person's word. A person
 * presses a button and sees what happens; an agent has to show it first and say
 * that they agreed. The rule is in every guide too, but agents that had read it
 * still skipped it: a plain "they agreed" was ticked on the first try. So asking
 * somebody takes a code that only comes back with what has to be shown.
 */

import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { ApproveTaskInput } from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
import { isAgentRequest } from "../../../logic/authorship";
import type { TaskPO } from "../schema/tasks";
import { myId } from "./access";

interface Asked {
  title: string;
  assignee: UserRefVO;
  dueDate: string | null;
  nodeId: string | null;
}

/** With the day of the week: agents that count "by Thursday" themselves are a day off at times. */
const dayName = (dueDate: string): string =>
  new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" }).format(
    new Date(`${dueDate}T00:00:00Z`),
  );

const describe = ({ assignee, dueDate, title }: Asked): string => {
  const who = assignee.name
    ? `${assignee.name}${assignee.email ? ` (${assignee.email})` : ""}`
    : (assignee.email ?? assignee.id);
  return `- ${who}: ${title}, ${dueDate ? `by ${dayName(dueDate)}, ${dueDate}` : "no day"}`;
};

const refuse = (message: string, data: { confirmation?: string } = {}) =>
  new ORPCError("PRECONDITION_FAILED", { message, data: { reason: "ask_first", ...data } });

const AGAIN = "send the same request with confirmedByUser (CLI: --confirmed-by-user)";

/** The same for the same people, words and days, so that a yes counts only for what was shown. */
const confirmationFor = (others: readonly Asked[]): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        myId(),
        ...others.map(({ assignee, dueDate, title }) => [assignee.id, title, dueDate]).sort(),
      ]),
    )
    .digest("hex")
    .slice(0, 8);

/** Asking sends an email, and an email cannot be taken back. */
export const assertPersonAgreed = (
  asked: readonly Asked[],
  confirmation: string | undefined,
): void => {
  if (!isAgentRequest()) return;
  const others = asked.filter(({ assignee }) => assignee.id !== myId());
  if (others.length === 0) return;
  const expected = confirmationFor(others);
  if (confirmation === expected) return;
  const loose = others.some(({ nodeId }) => !nodeId)
    ? " If a task is about a page or a record, find that first and add its nodeId or recordId, so they can open it from the task."
    : "";
  const shown = others.map(describe).join("\n");
  const again = `send the same request with confirmation ${expected} (CLI: --confirmation ${expected})`;
  throw refuse(
    confirmation
      ? `Nothing was sent. The code you gave does not stand for this: it is for another person, title or day.\n${shown}\nIf the person you work for asked for exactly this, ${again}. If not, show them this and end your turn.`
      : `Nothing was sent yet. Everybody named gets an email, so the person you work for has to see this first:\n${shown}\nIf they have not: show it to them in one question and end your turn now. That they told you to ask is no yes yet. After their yes, or if they already saw exactly this and said yes, do not ask again: ${again}.${loose}`,
    { confirmation: expected },
  );
};

/** Finishing, handing over or changing a task: somebody else is told each time. */
export const assertPersonSaidSo = (
  task: Pick<TaskPO, "requesterId" | "assigneeId" | "waitingOnId">,
  newAssigneeId: string | null,
  confirmedByUser: boolean | undefined,
): void => {
  if (confirmedByUser || !isAgentRequest()) return;
  // Nobody but its own person has anything to do with it, before or after.
  const people = [task.requesterId, task.assigneeId, task.waitingOnId, newAssigneeId];
  if (people.every((personId) => personId === null || personId === myId())) return;
  throw refuse(
    `Nothing was changed. The other person is told about it, so it needs the word of the person you work for. If this is what they just told you to do, ${AGAIN}. If not, ask them and end your turn.`,
  );
};

/** Drafts take effect only by the yes of the person who has the task, not by that of their agent. */
export const assertPersonSawDrafts = ({
  confirmedByUser,
  draftsVersion,
}: Pick<ApproveTaskInput, "confirmedByUser" | "draftsVersion">): void => {
  if (!isAgentRequest()) return;
  if (!confirmedByUser) {
    throw refuse(
      `Nothing took effect. Tell the person you work for what the drafts change, with the link, and end your turn. Being told to do the task is not a yes to these drafts. When they answer yes, ${AGAIN} and the draftsVersion you read with the drafts.`,
    );
  }
  if (!draftsVersion) {
    throw refuse(
      "Nothing took effect. Say which drafts they saw: send draftsVersion (CLI: --drafts-version), which came with the drafts and is in tasks get. If you read it only now, check first that the drafts still say what you told them.",
    );
  }
};
