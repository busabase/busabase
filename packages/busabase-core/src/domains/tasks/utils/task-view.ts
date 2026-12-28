/**
 * How a task reads to the person looking at it: one short state, one sentence,
 * one main button. Pure and shared by the web pages and the mobile app.
 */

import type { TaskDraftVO, TaskEventVO, TaskVO } from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
import type { TaskMessages } from "../../../i18n/tasks";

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
      const left = HAN.test(before) && /^\w/.test(value) ? " " : "";
      const right = HAN.test(after) && /\w$/.test(value) ? " " : "";
      return `${before}${left}${after === " " ? value.trimEnd() : value}${right}`;
    },
  );

export type NameOf = (user: UserRefVO | null) => string;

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

export const describeTaskState = (task: TaskVO, copy: TaskMessages, nameOf: NameOf): TaskState => {
  if (task.status === "done") return { label: copy.done, tone: "done" };
  if (task.status === "cancelled") return { label: copy.cancelled, tone: "quiet" };
  const mine = task.you.turn;
  const name = nameOf(task.turn);
  if (!task.turn) return { label: copy.inReview, tone: "quiet" };
  if (task.status === "waiting") {
    return mine
      ? { label: copy.answerYou, tone: "attention" }
      : { label: fill(copy.answer, { name }), tone: "quiet" };
  }
  if (hasDraft(task, "needs_yes")) {
    return mine
      ? { label: copy.needsYourOk, tone: "attention" }
      : { label: fill(copy.needsOk, { name }), tone: "active" };
  }
  if (task.claim) return { label: fill(copy.working, { name: task.claim.by }), tone: "active" };
  if (hasDraft(task, "redoing")) return { label: copy.reworking, tone: "active" };
  // Their agent began, or its day has come: started, yet it waits for them.
  if (task.status === "in_progress" && !task.you.needed) {
    return { label: mine ? copy.workingYou : fill(copy.working, { name }), tone: "active" };
  }
  return mine
    ? { label: copy.startYou, tone: "attention" }
    : { label: fill(copy.start, { name }), tone: "quiet" };
};

/** What the short state leaves open, or null when it says it all. */
export const explainTaskState = (task: TaskVO, copy: TaskMessages): string | null => {
  if (isTaskClosed(task)) return null;
  const returned = task.drafts.find(({ state }) => state === "returned");
  if (returned?.feedback) return fill(copy.reviewReturned, { text: returned.feedback });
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

export const describeTaskPeople = (task: TaskVO, copy: TaskMessages, nameOf: NameOf): string => {
  const { requester, assignee, you } = task;
  if (you.requester && you.assignee) return copy.ownTask;
  if (you.requester) return fill(copy.youAsked, { name: nameOf(assignee) });
  if (you.assignee) return fill(copy.askedYou, { name: nameOf(requester) });
  return fill(copy.asked, { from: nameOf(requester), to: nameOf(assignee) });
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

export const describeDue = (
  { dueDate, overdue }: Pick<TaskVO, "dueDate" | "overdue">,
  copy: TaskMessages,
  locale: string,
  now: Date,
): string | null =>
  dueDate && fill(overdue ? copy.overdue : copy.due, { day: describeDay(dueDate, locale, now) });

/** The one thing to press. Null when it is somebody else's turn. */
export type TaskMainAction = "look" | "complete" | "reply" | "visit";

export const mainTaskAction = (task: TaskVO): TaskMainAction | null => {
  if (isTaskClosed(task)) {
    return task.status === "done" && task.you.requester && task.place?.href ? "visit" : null;
  }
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
  return task.you.assignee && !task.you.requester ? "ask" : "say";
};

export interface TaskSections {
  needed: TaskVO[];
  working: TaskVO[];
  waiting: TaskVO[];
}

/** The viewer's own open tasks, the ones that stop without them first. */
export const sortIntoSections = (tasks: readonly TaskVO[]): TaskSections => {
  const sections: TaskSections = { needed: [], working: [], waiting: [] };
  for (const task of tasks) {
    if (isTaskClosed(task)) continue;
    if (task.you.needed) sections.needed.push(task);
    else if (task.you.turn) sections.working.push(task);
    else sections.waiting.push(task);
  }
  return sections;
};

const asPerson = (value: unknown): UserRefVO | null =>
  value && typeof value === "object" && "id" in value ? (value as UserRefVO) : null;

/** What was prepared, or why it came back, in the words of whoever did it. */
export const taskEventWords = ({ detail }: TaskEventVO): string | null =>
  typeof detail.words === "string" ? detail.words : null;

/** One line of what happened. Null for something this version does not know. */
export const describeTaskEvent = (
  { action, detail }: TaskEventVO,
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
    case "task.limited":
      return fill(copy.eventLimited, { who });
    case "task.edited":
      return fill(copy.eventEdited, { who });
    case "task.draft_approved":
      return fill(copy.eventApproved, { who });
    case "task.reassigned":
      return fill(copy.eventReassigned, {
        who,
        from: nameOf(asPerson(detail.from)),
        to: nameOf(asPerson(detail.to)),
      });
    case "task.due_changed":
      return typeof detail.to === "string"
        ? fill(copy.eventDue, { who, day: describeDay(detail.to, locale, now) })
        : fill(copy.eventNoDue, { who });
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
    case "involved_only":
      return copy.onlyTwo;
    default:
      return null;
  }
};

/** What tells one draft from the next: what it changes, then what whoever made it says about it. */
export const describeDraft = ({
  message,
  place,
}: Pick<TaskDraftVO, "message" | "place">): string | null =>
  [place, message].filter(Boolean).join(" · ") || null;
