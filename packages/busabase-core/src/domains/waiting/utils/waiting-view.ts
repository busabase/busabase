/**
 * How one waiting thing reads to the person it waits for: who did what, their
 * words, how it stands and the one thing to press. Pure and shared by the web
 * pages and the mobile app.
 */

import type { TaskPageVO } from "busabase-contract/domains/tasks/types";
import type { WaitingItemVO, WaitingVO } from "busabase-contract/domains/waiting/types";
import { markdownOneLine } from "openlib/utils/markdown-preview";
import type { TaskMessages } from "../../../i18n/tasks";
import type { WaitingMessages } from "../../../i18n/waiting";
import { movedTo } from "../../dashboard/helpers/moved-pages";
import type { NextDaysStart } from "../../tasks/utils/next-days";
import {
  describeDay,
  describeDue,
  describeStanding,
  fill,
  localDay,
  type TaskState,
} from "../../tasks/utils/task-view";

/** The `waitingId` of the changes that nobody in particular has been asked to review. */
export const UNASSIGNED_REVIEWS = "unassigned";

export type WaitingAct =
  /** Go there: everything that has to be looked at first. */
  | "open"
  /** The same, and a word is all it takes, so it can also be said from here. */
  | "reply"
  /** Nobody has it: it can be taken from here. */
  | "take"
  /** A reminder: it can be ticked off from here. */
  | "finish";

/** Where a thing belongs besides the Inbox, which has all of them. */
export type WaitingArea = "tasks" | "changes" | "comments" | "other";
export const WAITING_AREAS: readonly WaitingArea[] = ["tasks", "changes", "comments", "other"];

const AREA_PARAM = "inboxKind";

/** Names "all" too: links keep what is in the address already. */
export const inboxHref = (area: WaitingArea | "all"): string => `/inbox?${AREA_PARAM}=${area}`;

/** Null for all of them. */
export const readInboxArea = (search: string): WaitingArea | null => {
  const asked = new URLSearchParams(search).get(AREA_PARAM);
  return WAITING_AREAS.find((area) => area === asked) ?? null;
};

interface KindView {
  /** What has no page of its own is `other`. */
  area?: WaitingArea;
  /** After the name of whoever is behind it. */
  did: keyof WaitingMessages;
  /** Instead of all that, when nobody is. */
  alone?: keyof WaitingMessages;
  /** The same with the agent it came through. */
  aloneVia?: keyof WaitingMessages;
  chip?: keyof WaitingMessages;
  button: keyof WaitingMessages;
  act?: WaitingAct;
  /** It is known by its name; its text says more. The others are known by their words. */
  byName?: boolean;
}

const KINDS: Record<string, KindView> = {
  task: { area: "tasks", did: "task", alone: "ownTask", button: "look" },
  task_question: {
    area: "tasks",
    did: "taskQuestion",
    chip: "toAnswer",
    button: "reply",
    act: "reply",
  },
  comment: { area: "comments", did: "comment", chip: "toAnswer", button: "reply", act: "reply" },
  change_request: { area: "changes", did: "changeRequest", chip: "toReview", button: "review" },
  agent_changes: {
    area: "changes",
    did: "theirChanges",
    alone: "agentChanges",
    aloneVia: "agentChangesVia",
    chip: "toReview",
    button: "review",
  },
  approved_change: { area: "changes", did: "approvedChange", chip: "toMerge", button: "merge" },
  returned_change: { area: "changes", did: "returnedChange", chip: "toRedo", button: "look" },
  workflow_approval: {
    did: "workflowApproval",
    alone: "workflowStopped",
    chip: "toApprove",
    button: "approve",
  },
  agent_question: {
    did: "agentQuestion",
    alone: "agentQuestion",
    aloneVia: "agentStopped",
    chip: "toAnswer",
    button: "answer",
  },
  access_request: { did: "accessRequest", chip: "toDecide", button: "decide" },
  join_request: { did: "joinRequest", chip: "toDecide", button: "decide" },
  invitation: { did: "invitation", chip: "toAnswer", button: "look" },
  personal_task: {
    area: "tasks",
    did: "personalTask",
    alone: "personalTask",
    aloneVia: "personalTaskVia",
    button: "done",
    act: "finish",
  },
  unassigned_task: { area: "tasks", did: "unassignedTask", button: "take", act: "take" },
  broken_connection: { did: "brokenConnection", alone: "brokenConnection", button: "reconnect" },
  workflow_failure: {
    did: "workflowFailure",
    alone: "workflowFailure",
    button: "seeWhy",
    byName: true,
  },
  expiring_key: { did: "expiringKey", alone: "expiringKey", button: "extend" },
  plan_limit: { did: "planLimit", alone: "planLimit", button: "seeUsage" },
  plan_full: { did: "planFull", alone: "planFull", button: "seeUsage" },
};

/** What a plan can run out of: the `id` of a `plan_limit` and a `plan_full`. */
const METERS = ["records", "nodes", "storage"] as const;

/** Those whose words come after a title. */
const TITLED = new Set(["task", "task_question", "change_request", "returned_change"]);

export interface WaitingView {
  /** The sentence, after the name when it is `named`. */
  did: string;
  /** Whether it starts with who it is, also when that person is not known (any more). */
  named: boolean;
  /** What it is about: a title, or what they wrote. */
  headline: string;
  /** Their words below the title, when there is one. */
  detail: string | null;
  state: TaskState | null;
  button: string;
  act: WaitingAct;
}

/** `Function step "Send it" (send) failed: Offline`: the step, unless it is all there is, and why. */
const STEP_FAILED = /^(?:[A-Z][a-z ]*step|Condition) "(.+?)"(?: \([^)]*\))? failed: /;

const wordsOf = ({ amount, id, kind, place, text, what }: WaitingItemVO, copy: WaitingMessages) => {
  if (kind === "agent_changes" && amount) {
    return { headline: fill(copy.changesCount, { count: amount }), detail: null };
  }
  const written = text?.trim() || null;
  if (KINDS[kind]?.byName && place) {
    const why = written?.replace(STEP_FAILED, (_, step) => (step === place ? "" : `${step}: `));
    return { headline: place, detail: why ? why.replace(/\s+/g, " ") : null };
  }
  const meter = kind.startsWith("plan_") ? METERS.find((known) => known === id) : undefined;
  if (meter) return { headline: [copy[meter], written].filter(Boolean).join(" "), detail: null };
  if (!written) return { headline: place ?? what, detail: null };
  if (!TITLED.has(kind) && kind !== "personal_task") {
    return { headline: markdownOneLine(written), detail: null };
  }
  const [title = "", ...rest] = written.split("\n\n");
  return { headline: markdownOneLine(title), detail: markdownOneLine(rest.join("\n")) || null };
};

export const areaOf = (kind: string): WaitingArea => KINDS[kind]?.area ?? "other";

export const kindsOf = (area: WaitingArea): string[] =>
  Object.keys(KINDS).filter((kind) => areaOf(kind) === area);

/** Null when the server is too old to say it and has more than it sent. */
export const countAreas = ({
  byKind,
  count,
  items,
}: WaitingVO["needsYou"]): Record<WaitingArea, number> | null => {
  if (!byKind && items.length < count) return null;
  const counts = { tasks: 0, changes: 0, comments: 0, other: 0 };
  if (byKind) for (const [kind, some] of Object.entries(byKind)) counts[areaOf(kind)] += some;
  else for (const { kind } of items) counts[areaOf(kind)] += 1;
  return counts;
};

/** How many of one kind, as far as the server tells. */
export const countKind = ({ byKind, items }: WaitingVO["needsYou"], kind: string): number =>
  byKind ? (byKind[kind] ?? 0) : items.filter((item) => item.kind === kind).length;

/** A server that does not count by kind has no list of discussions either. */
export const hasDiscussions = (waiting: WaitingVO | null | undefined): boolean =>
  waiting !== null && !(waiting && !waiting.needsYou.byKind);

export const itemsOf = (items: readonly WaitingItemVO[], area: WaitingArea): WaitingItemVO[] =>
  items.filter(({ kind }) => areaOf(kind) === area);

export type WaitingNumbers = Partial<Record<"all" | WaitingArea, number>>;

/** Empty while they are not known, or when "none" would be a guess. */
export const numbersOf = (waiting: WaitingVO | null | undefined): WaitingNumbers => {
  if (!waiting) return {};
  const all = { all: waiting.needsYou.count, ...countAreas(waiting.needsYou) };
  return waiting.incomplete
    ? Object.fromEntries(Object.entries(all).filter(([, count]) => count > 0))
    : all;
};

/** Whether the list ends before all of it is there, so that an area is asked for by itself. */
export const isCut = (waiting: WaitingVO | null | undefined): boolean =>
  Boolean(waiting && waiting.needsYou.items.length < waiting.needsYou.count);

/**
 * The rows of one area and how many there are, those or more. `own` was asked for it alone.
 * `isUnknown`: there are none, and some may be missing, so "nothing waits" would be a guess.
 */
export const waitingOf = (
  waiting: WaitingVO | null | undefined,
  area: WaitingArea | null,
  own?: WaitingVO,
): { count: number; isUnknown: boolean; items: WaitingItemVO[] } => {
  const all = (own ?? waiting)?.needsYou.items ?? [];
  const items = area ? itemsOf(all, area) : all;
  const known = area ? waiting && countAreas(waiting.needsYou)?.[area] : waiting?.needsYou.count;
  const count = Math.max(known ?? 0, items.length);
  const isPartly = waiting?.incomplete === true || known === undefined;
  return { count, isUnknown: Boolean(waiting) && isPartly && count === 0, items };
};

export const isKnownKind = ({ kind }: Pick<WaitingItemVO, "kind">): boolean => kind in KINDS;

/**
 * What waits in the open space, and what is the reader's alone. The most one request
 * gives: whoever has more waiting deals with these first. Shared so that a server that
 * reads it for a page asks the same question as the page does.
 */
/**
 * Query key of the numbers beside the other spaces, outside `orpc.waiting.key()`:
 * every change refreshes the lists under that key, and these are counted for a
 * whole account, so they wait until they are five minutes old.
 */
export const WAITING_ELSEWHERE_KEY = "busabase-waiting-elsewhere";

export const waitingHereInput = () => ({ scope: "space" as const, limit: 50 });

/** What nobody has yet: enough to leave out what stands above it on Home already. */
export const unassignedInput = () => ({ view: "unassigned" as const, pageSize: 20 });

/** The lists Home opens with. */
export interface HomeStart {
  /** Null when they could not be read: the browser asks for them again. */
  days: NextDaysStart | null;
  waiting: WaitingVO;
  unassigned: TaskPageVO;
}

/** Something that needs the reader. A kind this version does not know says so itself. */
export const describeNeed = (
  item: WaitingItemVO,
  copy: WaitingMessages,
  taskCopy: TaskMessages,
): WaitingView => {
  const { from, kind, task, via } = item;
  const view = KINDS[kind];
  if (!view) {
    return {
      ...wordsOf(item, copy),
      did: item.what,
      named: from !== null,
      state: null,
      button: copy.look,
      act: "open",
    };
  }
  const isOwnOpenTask = kind === "unassigned_task" && !from;
  const named = from !== null || !(isOwnOpenTask || view.alone);
  const did = isOwnOpenTask
    ? taskCopy.youOpened
    : from || !view.alone
      ? copy[view.did]
      : via && view.aloneVia
        ? fill(copy[view.aloneVia], { agent: via })
        : copy[view.alone];
  const state: TaskState | null =
    kind === "task" && task?.drafts.length
      ? { label: taskCopy.needsYourOk, tone: "attention" }
      : kind === "unassigned_task"
        ? { label: taskCopy.unassigned, tone: "attention" }
        : view.chip
          ? { label: copy[view.chip], tone: "attention" }
          : null;
  return {
    ...wordsOf(item, copy),
    did,
    named,
    state,
    button: copy[view.button],
    act: view.act ?? "open",
  };
};

/** By when, in the reader's words. Null when it has no day. */
export const describeWhenDue = (
  { dueAt, endsAt, kind }: Pick<WaitingItemVO, "dueAt" | "endsAt" | "kind">,
  taskCopy: TaskMessages,
  locale: string,
  now = new Date(),
): { text: string; overdue: boolean } | null => {
  // Which day a moment is depends on where the reader is.
  const ends = endsAt ? new Date(endsAt) : null;
  const day = ends ? localDay(ends) : dueAt;
  if (!day) return null;
  const overdue = ends ? ends <= now : day < localDay(now);
  // Nobody set the reader a deadline: it is the day they picked to be reminded.
  const text =
    kind === "personal_task" && !overdue
      ? describeDay(day, locale, now)
      : describeDue({ dueDate: day, overdue }, taskCopy, locale, now);
  return text ? { text, overdue } : null;
};

/**
 * The day it has waited since. Null for a plan: it fills up little by little, and
 * the last thing added, which is all that is known, always was just now.
 */
export const waitingSince = ({ kind, since }: Pick<WaitingItemVO, "kind" | "since">) =>
  kind.startsWith("plan_") ? null : localDay(new Date(since));

/** Something the reader asked for and has no answer to yet, or has one now. */
export const describeAnswer = (
  item: WaitingItemVO,
  name: string,
  copy: WaitingMessages,
  taskCopy: TaskMessages,
  /** They have answered already, and the reader does not know it yet. */
  hasAnswer: boolean,
): Pick<WaitingView, "headline" | "detail"> & { state: TaskState } => {
  const quiet: TaskState | null = item.quiet ? { label: copy.quiet, tone: "attention" } : null;
  const standing = item.task ? describeStanding(item.task.state, name, taskCopy) : null;
  const words = wordsOf(item, copy);
  const asked = hasAnswer ? item.comment?.inReplyTo : null;
  return {
    // "Got it" says nothing without what it was said to.
    headline: asked ? markdownOneLine(asked) : words.headline,
    detail: asked ? words.headline : words.detail,
    state:
      quiet ??
      standing ??
      (hasAnswer
        ? { label: `${name} ${copy.answered}`, tone: "done" }
        : { label: fill(taskCopy.answer, { name }), tone: "quiet" }),
  };
};

/**
 * Where its button leads. A prepared change is decided on its own page, so that
 * is one step less; an address outside the workspace is a page load.
 */
export const waitingTarget = (
  item: WaitingItemVO,
): { href: string; isExternal: boolean } | null => {
  const [draft] = item.task?.drafts ?? [];
  if (draft) return { href: `/inbox/${draft.changeRequestId}`, isExternal: false };
  if (item.href) return { href: movedTo(item.href) ?? item.href, isExternal: false };
  return item.url ? { href: item.url, isExternal: true } : null;
};

/** The server does not know this request at all: it is older than what asks. */
export const isMissingOnServer = (error: unknown): boolean => {
  const { code, status } = (error ?? {}) as { code?: unknown; status?: unknown };
  return code === "NOT_FOUND" || status === 404;
};
