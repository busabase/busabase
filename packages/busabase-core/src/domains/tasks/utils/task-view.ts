/**
 * How a task reads to the person looking at it: one short state, one sentence,
 * one main button. Pure and shared by the web pages and the mobile app.
 */

import type { TaskDraftVO, TaskEventVO, TaskVO } from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
import { markdownOneLine } from "openlib/utils/markdown-preview";
import type { TaskMessages } from "../../../i18n/tasks";
import { withoutMarks } from "../../people/utils/people-in-text";

// A plain range: the phone's engine has no `\p{Script=Han}`.
const HAN = /[\u3400-\u9fff]/;

/**
 * `fmt` for sentences around names: a Chinese one gets a space where a name in
 * Latin letters touches it, "请 Mia 办", and none in "请小林办".
 */
export const fill = (template: string, params: Record<string, string | number>): string =>
  template.replace(
    /(.?)\{(\w+)\}(?=(.?))/gu,
    (whole, before: string, key: string, after: string) => {
      if (!(key in params)) return whole;
      const value = String(params[key]);
      const read = withoutMarks(value);
      const left = HAN.test(before) && /^\w/.test(read) ? " " : "";
      const right = HAN.test(after) && /\w$/.test(read) ? " " : "";
      return `${before}${left}${after === " " ? value.trimEnd() : value}${right}`;
    },
  );

export type NameOf = (user: UserRefVO | null) => string;

/** "Lin, Mia" and 「小林、阿杰」. */
export const listNames = (names: readonly string[], locale: string): string =>
  names.join(/^(zh|ja)/.test(locale) ? "、" : ", ");

export type TaskTone = "attention" | "active" | "done" | "quiet";

export interface TaskState {
  label: string;
  tone: TaskTone;
}

const TASK_GROUP_ID = /^tgr/;

/** `/tasks/<id>` opens one task, or everything asked for in one go. */
export const isTaskGroupId = (id: string): boolean => TASK_GROUP_ID.test(id);

export const isTaskClosed = ({ status }: Pick<TaskVO, "status">): boolean =>
  status === "done" || status === "cancelled";

export const draftsToDecide = (task: TaskVO) =>
  task.drafts.filter(({ state }) => state === "needs_yes");

/**
 * What a yes on the review page of one prepared change covers. `count` is 0 when
 * there is nothing to say yes to there: it no longer fits, or it was sent back
 * while other changes are ready, and the yes to those leaves it out.
 */
export const describeYes = (
  drafts: TaskVO["drafts"],
  status: string,
  copy: TaskMessages,
): { count: number; explanation: string } => {
  const ready = Math.max(1, drafts.filter(({ state }) => state === "needs_yes").length);
  const redoing = drafts.filter(({ state }) => state === "redoing").length;
  if (status === "conflict") return { count: 0, explanation: copy.notApplied };
  if (status === "changes_requested") {
    const others = drafts.some(({ state }) => state === "needs_yes");
    return { count: others ? 0 : Math.max(1, redoing), explanation: copy.reworkingNow };
  }
  const words =
    redoing > 0
      ? fill(copy.yourOkSome, { count: ready, total: ready + redoing })
      : ready > 1
        ? fill(copy.yourOkMany, { count: ready })
        : copy.yourOkBody;
  return { count: ready, explanation: words };
};

/** Right after that yes. */
export const describeAfterYes = (task: TaskVO, copy: TaskMessages): string =>
  isTaskClosed(task) ? copy.okDone : hasDraft(task, "redoing") ? copy.okSome : copy.reviewNote;

const hasDraft = (task: TaskVO, state: string) =>
  task.drafts.some((draft) => draft.state === state);

/** How far it has come, whoever looks at it. */
export type TaskStanding =
  | "unassigned"
  | "asked"
  | "working"
  | "question"
  | "draft"
  | "in_review"
  | "done"
  | "cancelled";

export const taskStanding = (task: TaskVO): TaskStanding => {
  if (task.status === "done" || task.status === "cancelled") return task.status;
  if (!task.assignee) return "unassigned";
  if (!task.turn) return "in_review";
  if (task.status === "waiting") return "question";
  if (hasDraft(task, "needs_yes")) return "draft";
  // Their agent began, or its day has come: started, yet it waits for them.
  const started = task.status === "in_progress" && !task.you.needed;
  return task.claim || hasDraft(task, "redoing") || started ? "working" : "asked";
};

/** The same for somebody who waits for `name`, in the few words of a list. */
export const describeStanding = (
  standing: string,
  name: string,
  copy: TaskMessages,
): TaskState | null => {
  switch (standing) {
    case "done":
      return { label: copy.done, tone: "done" };
    case "cancelled":
      return { label: copy.cancelled, tone: "quiet" };
    case "unassigned":
      return { label: copy.unassigned, tone: "quiet" };
    case "in_review":
      return { label: copy.inReview, tone: "quiet" };
    case "question":
      return { label: fill(copy.answer, { name }), tone: "quiet" };
    case "draft":
      return { label: fill(copy.needsOk, { name }), tone: "active" };
    case "working":
      return { label: fill(copy.working, { name }), tone: "active" };
    case "asked":
      return { label: fill(copy.start, { name }), tone: "quiet" };
    default:
      return null;
  }
};

const YOUR_TURN: Partial<Record<TaskStanding, keyof TaskMessages>> = {
  question: "answerYou",
  draft: "needsYourOk",
  asked: "startYou",
};

export const describeTaskState = (task: TaskVO, copy: TaskMessages, nameOf: NameOf): TaskState => {
  const standing = taskStanding(task);
  if (standing === "working") {
    if (task.claim) return { label: fill(copy.working, { name: task.claim.by }), tone: "active" };
    if (hasDraft(task, "redoing")) return { label: copy.reworking, tone: "active" };
    if (task.you.turn) return { label: copy.workingYou, tone: "active" };
  }
  const yours = task.you.turn ? YOUR_TURN[standing] : undefined;
  if (yours) return { label: copy[yours], tone: "attention" };
  return (
    describeStanding(standing, nameOf(task.turn), copy) ?? { label: task.status, tone: "quiet" }
  );
};

/** What the short state leaves open, or null when it says it all. */
export const explainTaskState = (task: TaskVO, copy: TaskMessages): string | null => {
  if (isTaskClosed(task)) return null;
  const returned = task.drafts.find(({ state }) => state === "returned");
  if (returned?.feedback) return fill(copy.reviewReturned, { text: returned.feedback });
  if (!task.assignee) {
    return task.team
      ? fill(copy.openToGroup, { group: groupName(task, copy) })
      : copy.openToAnybody;
  }
  if (!task.turn) return copy.reviewNote;
  const [draft] = draftsToDecide(task);
  if (draft) {
    if (!task.you.assignee) return copy.notInEffect;
    return draft.via ? fill(copy.readyBy, { agent: draft.via }) : copy.ready;
  }
  const redoing = task.drafts.find(({ state }) => state === "redoing");
  if (!redoing) return null;
  return redoing.feedback ? fill(copy.sentBack, { text: redoing.feedback }) : copy.sentBackPlain;
};

const groupName = ({ team }: Pick<TaskVO, "team">, copy: TaskMessages): string =>
  team?.name ?? copy.deletedGroup;

export const describeTaskPeople = (task: TaskVO, copy: TaskMessages, nameOf: NameOf): string => {
  const { requester, assignee, team, you } = task;
  if (!assignee) {
    if (team) {
      const group = groupName(task, copy);
      return you.requester
        ? fill(copy.youAsked, { name: group })
        : fill(copy.asked, { from: nameOf(requester), to: group });
    }
    return you.requester ? copy.youOpened : fill(copy.opened, { name: nameOf(requester) });
  }
  if (you.requester && you.assignee) return copy.ownTask;
  if (you.requester) return fill(copy.youAsked, { name: nameOf(assignee) });
  if (you.assignee) return fill(copy.askedYou, { name: nameOf(requester) });
  return fill(copy.asked, { from: nameOf(requester), to: nameOf(assignee) });
};

/** Everybody who does it, whoever has it first. An older server says nothing about who joined. */
export const doersOf = ({ assignee, participants }: TaskVO): UserRefVO[] =>
  [assignee, ...(participants ?? [])].filter((person) => person !== null);

/** Who does it when several do, and whose turn it is. Null for the usual two. */
export const describeTogether = (
  task: TaskVO,
  copy: TaskMessages,
  nameOf: NameOf,
  locale: string,
): string | null => {
  if ((task.participants ?? []).length === 0) return null;
  const turn = task.you.turn
    ? copy.turnNowYou
    : task.turn && fill(copy.turnNow, { name: nameOf(task.turn) });
  return [fill(copy.together, { names: listNames(doersOf(task).map(nameOf), locale) }), turn]
    .filter(Boolean)
    .join(" · ");
};

/**
 * Several do it one after the other, and it is the reader's part now: they have it, or whoever had
 * it named them.
 */
export const canPassOn = (task: TaskVO): boolean => {
  const main = mainTaskAction(task);
  const isTheirPart = main === "complete" || (main === "reply" && task.you.joined === true);
  return isTheirPart && task.permissions.reassign && (task.participants ?? []).length > 0;
};

/**
 * Whoever may finish it finds that in sight, also when something else comes first or it is somebody
 * else's turn: whoever asked for it often hears elsewhere that it is done. The one exception is a
 * prepared change, see `canFinishInMenu`.
 */
export const canFinishToo = (task: TaskVO): boolean =>
  task.permissions.complete && mainTaskAction(task) !== "complete" && task.drafts.length === 0;

/**
 * Where finishing is not a button. A change that waits for somebody's yes is thrown away by it, so
 * it takes a second look. One that a reviewer has is not: the task ends when they approve, and until
 * then saying "done" changes nothing.
 */
export const canFinishInMenu = (task: TaskVO): boolean =>
  task.permissions.complete &&
  mainTaskAction(task) !== "complete" &&
  task.drafts.every(({ state }) => state === "needs_yes" || state === "redoing");

/** Finishing in the menu, where it has to say what it does not wait for. */
export const nameFinish = ({ drafts }: Pick<TaskVO, "drafts">, copy: TaskMessages): string =>
  drafts.length > 0 ? copy.finishWithout : copy.complete;

/** Who joined besides the reader when it is their turn: the likely next ones. */
export const nextInTask = ({ participants, turn, you }: TaskVO): UserRefVO[] =>
  (participants ?? []).filter(({ id }) => !(you.turn && id === turn?.id));

/** Who hears what the reader writes there: the two people, and whoever has it now. */
export const listenersOf = ({ assignee, requester, turn, you }: TaskVO): UserRefVO[] => {
  const others = [
    you.requester ? null : requester,
    you.assignee ? null : assignee,
    you.turn ? null : turn,
  ].filter((person): person is UserRefVO => person !== null);
  return others.filter(({ id }, index) => others.findIndex((person) => person.id === id) === index);
};

/** Whose face goes beside a task: the other person in it. */
export const otherPerson = ({ requester, assignee, you }: TaskVO): UserRefVO =>
  you.requester ? (assignee ?? requester) : requester;

const DAY_MS = 24 * 60 * 60 * 1000;
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;

export const localDay = (date: Date): string =>
  [
    String(date.getFullYear()).padStart(4, "0"),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");

/** The phone's JavaScript engine has no `Intl.RelativeTimeFormat`; these are its languages. */
const NEAR_DAYS: Record<string, readonly [string, string, string]> = {
  en: ["yesterday", "today", "tomorrow"],
  "zh-CN": ["昨天", "今天", "明天"],
};

const describeNearDay = (away: number, locale: string): string | undefined =>
  typeof Intl.RelativeTimeFormat === "function"
    ? new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(away, "day")
    : NEAR_DAYS[locale]?.[away + 1];

/** "today", "Friday", "Jan 12": as near as it is, as short as it can be. */
export const describeDay = (day: string, locale: string, now: Date): string => {
  const away = dayNumber(day) - dayNumber(localDay(now));
  const near = Math.abs(away) <= 1 ? describeNearDay(away, locale) : undefined;
  if (near) return near;
  const date = new Date(`${day}T00:00:00Z`);
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(date);
  if (away > 1 && away < 7) return format({ weekday: "long" });
  return format({
    month: "short",
    day: "numeric",
    ...(day.slice(0, 4) === String(now.getFullYear()) ? {} : { year: "numeric" }),
  });
};

interface Days {
  startDate?: string | null;
  dueDate: string | null;
}

/** The one day, or the first and the last: "Jan 1 – Jan 3". */
export const describeDays = (
  { dueDate, startDate }: Days,
  locale: string,
  now: Date,
): string | null =>
  dueDate &&
  [startDate, dueDate].flatMap((day) => (day ? [describeDay(day, locale, now)] : [])).join(" – ");

export const describeDue = (
  task: Days & Pick<TaskVO, "overdue">,
  copy: TaskMessages,
  locale: string,
  now: Date,
): string | null => {
  const day = describeDays(task, locale, now);
  if (!day || (task.startDate && !task.overdue)) return day;
  return fill(task.overdue ? copy.overdue : copy.due, { day });
};

/** The one thing to press. Null when it is somebody else's turn. */
export type TaskMainAction = "look" | "complete" | "reply" | "visit" | "take";

export const mainTaskAction = (task: TaskVO): TaskMainAction | null => {
  if (isTaskClosed(task)) {
    return task.status === "done" && task.you.requester && task.place?.href ? "visit" : null;
  }
  if (task.permissions.take) return "take";
  if (task.permissions.approve && draftsToDecide(task).length > 0) return "look";
  if (!task.you.turn) return null;
  if (task.status === "waiting") return task.permissions.comment ? "reply" : null;
  return task.permissions.complete ? "complete" : null;
};

/** Where the words in the box go. */
export type TaskReplyMode = "agent" | "answer" | "ask" | "say";

export const taskReplyMode = (task: TaskVO): TaskReplyMode => {
  if (isTaskClosed(task) || !task.turn) return "say";
  if (task.status === "waiting" && task.you.turn) return "answer";
  if (task.permissions.approve && draftsToDecide(task).length > 0) return "agent";
  // With several in it, "my part is done" must not ask anybody by itself.
  const isBetweenTwo = (task.participants ?? []).length === 0;
  return task.you.assignee && !task.you.requester && isBetweenTwo ? "ask" : "say";
};

/** Whether naming this person makes it their turn. An answer gives it back to whoever has it. */
export const passesTurnTo = (task: TaskVO, personId: string): boolean =>
  task.turn !== null && personId !== task.assignee?.id && (task.you.assignee || task.you.turn);

export interface TaskSections {
  needed: TaskVO[];
  working: TaskVO[];
  waiting: TaskVO[];
  /** Asked for by the viewer, and nobody has it. */
  unassigned: TaskVO[];
}

/** The viewer's own open tasks, the ones that stop without them first. */
export const sortIntoSections = (tasks: readonly TaskVO[]): TaskSections => {
  const sections: TaskSections = { needed: [], working: [], waiting: [], unassigned: [] };
  for (const task of tasks) {
    if (isTaskClosed(task)) continue;
    if (!task.assignee) sections.unassigned.push(task);
    else if (task.you.needed) sections.needed.push(task);
    else if (task.you.turn) sections.working.push(task);
    else sections.waiting.push(task);
  }
  return sections;
};

const asPerson = (value: unknown): UserRefVO | null =>
  value && typeof value === "object" && "id" in value ? (value as UserRefVO) : null;

const EDITED_PARTS = {
  title: "what",
  why: "why",
  materials: "materials",
  doneWhen: "doneWhen",
} as const satisfies Record<string, keyof TaskMessages>;
const QUOTED_CHARS = 160;

const onOneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Each part that was edited, as it was and as it is. */
const describeEdit = (detail: TaskEventVO["detail"], copy: TaskMessages): string | null => {
  const wordsOf = (side: unknown, part: string) => {
    const words = (side as Record<string, unknown> | undefined)?.[part];
    return typeof words === "string" ? words : "";
  };
  const quote = (words: string) =>
    words.length > QUOTED_CHARS ? `${words.slice(0, QUOTED_CHARS)}…` : words || copy.emptyPart;
  const describe = (part: string) => {
    const [from, to] = [wordsOf(detail.from, part), wordsOf(detail.to, part)];
    const [plainFrom, plainTo] = [markdownOneLine(from), markdownOneLine(to)];
    // Another address under the same words has to be seen as well.
    return plainFrom === plainTo
      ? { from: quote(onOneLine(from)), to: quote(onOneLine(to)) }
      : { from: quote(plainFrom), to: quote(plainTo) };
  };
  const lines = Object.entries(EDITED_PARTS)
    .filter(([part]) => detail.to && typeof detail.to === "object" && part in detail.to)
    .map(([part, label]) =>
      fill(copy.changedPart, {
        part: copy[label],
        ...describe(part),
      }),
    );
  return lines.length > 0 ? lines.join("\n") : null;
};

/** What was edited, what was prepared, or why it came back, in the words of whoever did it. */
export const taskEventWords = (
  { action, detail }: Pick<TaskEventVO, "action" | "detail">,
  copy: TaskMessages,
): string | null => {
  if (action === "task.edited") return describeEdit(detail, copy);
  return typeof detail.words === "string" ? detail.words : null;
};

const asDay = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** One line of what happened. Null for something this version does not know. */
export const describeTaskEvent = (
  { action, actor, detail }: TaskEventVO,
  copy: TaskMessages,
  nameOf: NameOf,
  /** Who did it, with what they did it with. */
  who: string,
  locale: string,
  now: Date,
): string | null => {
  switch (action) {
    case "task.created":
      return fill(copy.eventCreated, { who });
    case "task.completed":
      return fill(copy.eventCompleted, { who });
    case "task.reopened":
      return fill(copy.eventReopened, { who });
    case "task.cancelled":
      return fill(copy.eventCancelled, { who });
    case "task.claimed":
      return fill(copy.eventClaimed, { who });
    case "task.released":
      return fill(copy.eventReleased, { who });
    case "task.handed_in":
      return fill(copy.eventHandedIn, { who });
    case "task.joined":
      return fill(copy.eventJoined, { who });
    case "task.left": {
      const gone = asPerson(detail.person);
      return fill(copy.eventLeftIt, { who: gone ? nameOf(gone) : who });
    }
    case "task.limited":
      return fill(copy.eventLimited, { who });
    case "task.edited":
      return fill(copy.eventEdited, { who });
    case "task.draft_approved":
      return fill(copy.eventApproved, { who });
    case "task.reassigned": {
      const [from, to] = [asPerson(detail.from), asPerson(detail.to)];
      if (from && to && detail.left) {
        const line = detail.left === "assignee" ? copy.eventLeft : copy.eventAskerLeft;
        return fill(line, { name: nameOf(from), to: nameOf(to) });
      }
      if (!to) {
        return typeof detail.team === "string"
          ? fill(copy.eventToGroup, { who, group: detail.team })
          : fill(copy.eventPutBack, { who });
      }
      if (from && from.id === actor?.id) return fill(copy.eventHandedOn, { who, to: nameOf(to) });
      if (from) return fill(copy.eventReassigned, { who, from: nameOf(from), to: nameOf(to) });
      return actor?.id === to.id
        ? fill(copy.eventTaken, { who })
        : fill(copy.eventAssigned, { who, name: nameOf(to) });
    }
    case "task.due_changed": {
      const read = (last: unknown, first: unknown) =>
        describeDays({ startDate: asDay(first), dueDate: asDay(last) }, locale, now);
      const day = read(detail.to, detail.toStart);
      if (!day) return fill(copy.eventNoDue, { who });
      const from = read(detail.from, detail.fromStart);
      return from
        ? fill(copy.eventDueMoved, { who, from, day })
        : fill(copy.eventDue, { who, day });
    }
    case "task.draft_prepared":
      return fill(copy.eventPrepared, { who });
    case "task.draft_sent_back":
      return fill(copy.eventSentBack, { who });
    case "task.draft_reworked":
      return fill(copy.eventReworked, { who });
    default:
      return null;
  }
};

interface Refusal {
  reason?: unknown;
  names?: unknown;
  by?: unknown;
}

/** Why the server said no, in the reader's language. Null when it is not about tasks. */
export const explainTaskRefusal = (error: unknown, copy: TaskMessages): string | null => {
  const data = (error as { data?: Refusal } | null)?.data;
  switch (data?.reason) {
    case "assignee_without_access":
      return fill(copy.cannotOpen, {
        names: Array.isArray(data.names) ? data.names.join(", ") : "",
      });
    case "drafts_waiting":
      return copy.draftsWaiting;
    case "task_closed":
      return copy.alreadyClosed;
    case "drafts_changed":
      return copy.draftsChanged;
    case "draft_not_applied":
      return copy.notApplied;
    case "already_taken":
      return fill(copy.alreadyTaken, { name: typeof data.by === "string" ? data.by : "" });
    case "already_handed_over":
      return copy.alreadyHandedOver;
    case "involved_only":
      return copy.onlyTwo;
    default:
      return null;
  }
};

/** Whoever was faster has it: a row in a list goes away then, as if it had worked. */
export const isAlreadyTaken = (error: unknown): boolean =>
  (error as { data?: Refusal } | null)?.data?.reason === "already_taken";

/** What tells one draft from the next: what it changes, then what whoever made it says about it. */
export const describeDraft = ({
  message,
  place,
}: Pick<TaskDraftVO, "message" | "place">): string | null =>
  [place, message && markdownOneLine(message)].filter(Boolean).join(" · ") || null;
