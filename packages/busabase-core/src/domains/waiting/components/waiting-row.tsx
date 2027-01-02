"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { WaitingItemVO } from "busabase-contract/domains/waiting/types";
import type { CommentSubjectType } from "busabase-contract/types";
import { Button } from "kui/button";
import {
  AlarmClock,
  Bot,
  CircleDashed,
  Gauge,
  KeyRound,
  type LucideIcon,
  Unplug,
  Workflow,
} from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { type ReactNode, useState } from "react";
import { useLocation } from "wouter";
import { useCoreI18n } from "../../../i18n";
import { waitingMessages } from "../../../i18n/waiting";
import { newCommentIdempotencyKey } from "../../../logic/comment-mentions";
import { changeListHref } from "../../dashboard/helpers/change-request-lists";
import { formatRelativeTime } from "../../dashboard/helpers/format";
import { PersonFace, PersonLink } from "../../people/components/person-name";
import { StateChip, TaskProblem } from "../../tasks/components/task-parts";
import { useTakenNotice } from "../../tasks/hooks/use-taken-notice";
import { useRefreshTasks } from "../../tasks/hooks/use-task-actions";
import { useTaskCopy } from "../../tasks/hooks/use-task-copy";
import { describeDay, fill, isAlreadyTaken, localDay } from "../../tasks/utils/task-view";
import { useAreaNames } from "../hooks/use-waiting-of";
import {
  areaOf,
  describeAnswer,
  describeNeed,
  describeWhenDue,
  UNASSIGNED_REVIEWS,
  waitingSince,
  waitingTarget,
} from "../utils/waiting-view";

interface Props {
  item: WaitingItemVO;
  orpc: BusabaseQueryUtils;
}

export const useWaitingCopy = () => {
  const task = useTaskCopy();
  return { ...task, copy: waitingMessages[task.locale], taskCopy: task.copy };
};

/** What can be said or done without going there first. */
function useWaitingActs(orpc: BusabaseQueryUtils, item: WaitingItemVO) {
  const { copy } = useWaitingCopy();
  const queryClient = useQueryClient();
  const refresh = useRefreshTasks(orpc);
  const { sayMissed, sayTaken } = useTakenNotice();
  // One per row: pressed again after a lost reply, it must not be said twice.
  const [idempotencyKey] = useState(newCommentIdempotencyKey);
  const title = item.text ?? item.what;
  const run = useMutation({
    mutationFn: async (act: "got-it" | "take" | "finish") => {
      if (act === "take") await orpc.tasks.update.call({ taskId: item.id, take: true });
      else if (act === "finish") {
        await orpc.personalTasks.update.call({ personalTaskId: item.id, done: true });
      } else if (item.comment) {
        const { discussionId, subjectId, subjectType } = item.comment;
        await orpc.comments.create.call({
          subjectId,
          subjectType: subjectType as CommentSubjectType,
          body: copy.gotIt,
          // A question in a task is answered in its one conversation.
          ...(subjectType === "task" ? {} : { replyToCommentId: discussionId }),
          idempotencyKey,
        });
      }
    },
    onSuccess: (_, act) => {
      if (act === "take") sayTaken({ id: item.id, title });
    },
    onError: (error) => sayMissed(error, title),
    onSettled: async (_, __, act) => {
      // The discussion it was asked in may be open again within the minute.
      if (act === "got-it") {
        void queryClient.invalidateQueries({ queryKey: ["busabase", "comments"] });
        void queryClient.invalidateQueries({ queryKey: orpc.comments.key() });
      }
      await refresh();
    },
  });
  return run;
}

/** Things that nobody in particular is behind. */
const ICONS: Record<string, LucideIcon> = {
  personal_task: AlarmClock,
  workflow_approval: Workflow,
  workflow_failure: Workflow,
  agent_question: Bot,
  agent_changes: Bot,
  broken_connection: Unplug,
  expiring_key: KeyRound,
  plan_limit: Gauge,
  plan_full: Gauge,
};

function Face({
  className,
  item,
  within,
}: {
  className: string;
  item: WaitingItemVO;
  within?: boolean;
}) {
  if (item.from) return <PersonFace className={className} user={item.from} within={within} />;
  const Icon = ICONS[item.kind] ?? CircleDashed;
  return (
    <span
      aria-hidden
      className={`flex shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground ${className}`}
    >
      <Icon className="size-1/2" />
    </span>
  );
}

function Target({
  children,
  className,
  item,
}: Pick<Props, "item"> & { children: ReactNode; className?: string }) {
  const target = waitingTarget(item);
  const [page] = useLocation();
  if (!target) return <span className={className}>{children}</span>;
  return target.isExternal ? (
    <a className={className} href={target.href}>
      {children}
    </a>
  ) : (
    // Settings open over a page: over this one, so that closing them leads back to the list.
    <Link className={className} href={target.href.replace(/^\/home(?=\?settings=)/, page)}>
      {children}
    </Link>
  );
}

const dueText = (item: WaitingItemVO, { locale, taskCopy }: ReturnType<typeof useWaitingCopy>) => {
  const due = describeWhenDue(item, taskCopy, locale);
  return due ? (
    <span
      className={`shrink-0 text-xs ${due.overdue ? "text-rejected-strong dark:text-rejected-soft" : "text-muted-foreground"}`}
    >
      {due.text}
    </span>
  ) : null;
};

/** Its day, or since when it waits: by the hour today, by the day before that. */
const whenText = (item: WaitingItemVO, words: ReturnType<typeof useWaitingCopy>) => {
  const due = dueText(item, words);
  const since = waitingSince(item);
  if (due || !since) return due;
  const now = new Date();
  return (
    <span className="shrink-0 text-muted-foreground text-xs">
      {since < localDay(now)
        ? describeDay(since, words.locale, now)
        : formatRelativeTime(item.since, words.locale)}
    </span>
  );
};

/** Changes nobody has: one line, however many, and never part of the number. */
export function OpenReviews({ count }: { count: number | undefined }) {
  const { copy } = useWaitingCopy();
  if (!count) return null;
  return (
    <p className="px-1 text-muted-foreground text-xs" data-open-reviews={count}>
      <Link
        className="hover:text-foreground hover:underline"
        href={changeListHref("review", UNASSIGNED_REVIEWS)}
      >
        {fill(copy.openReviews, { count })}
      </Link>
    </p>
  );
}

/** Said below a list that may lack something: "nothing waits" would be a guess. */
export function Partly({ onRetry }: { onRetry: () => void }) {
  const messages = useCoreI18n();
  const { copy } = useWaitingCopy();
  return (
    <p className="px-1 text-muted-foreground text-xs" role="status">
      {copy.incomplete}{" "}
      <button className="underline underline-offset-2" onClick={onRetry} type="button">
        {messages.common.retry}
      </button>
    </p>
  );
}

/**
 * Its dot stands in the padding, and the line around it begins that much further to
 * the left, where it is cut off: so a line never begins with a dot.
 */
function Aside({ children }: { children: ReactNode }) {
  return (
    <span className="relative min-w-0 truncate pl-3">
      <span aria-hidden className="absolute left-1">
        ·
      </span>
      {children}
    </span>
  );
}

/** One thing that needs the reader: who, what, and the one thing to press. */
export function NeedRow({
  item,
  orpc,
  showArea = false,
}: Props & {
  /** Among things of other kinds: where it belongs. */
  showArea?: boolean;
}) {
  const words = useWaitingCopy();
  const names = useAreaNames();
  const area = areaOf(item.kind);
  const { copy, nameOf, taskCopy, whyFailed } = words;
  const acts = useWaitingActs(orpc, item);
  const { act, button, detail, did, headline, named, state } = describeNeed(item, copy, taskCopy);
  // Where one press is all of it, it is pressed here; the title still leads there.
  const isHere = act === "take" || act === "finish";

  return (
    <li
      className="grid gap-2 rounded-lg border border-border/70 bg-card px-4 py-3"
      data-waiting={item.kind}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Face className="size-8" item={item} />
        <div className="min-w-48 flex-1">
          <div className="overflow-hidden text-muted-foreground text-xs leading-5">
            <p className="-ml-3 flex flex-wrap">
              <span className="flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5 pl-3">
                {showArea && area !== "other" ? (
                  <span
                    className="shrink-0 rounded border border-border/70 px-1 text-[10px] leading-4"
                    data-area={area}
                  >
                    {names[area]}
                  </span>
                ) : null}
                {named ? (
                  <PersonLink
                    className="min-w-0 truncate font-medium text-foreground underline-offset-2 [a&]:hover:underline"
                    person={item.from}
                  >
                    {nameOf(item.from)}
                  </PersonLink>
                ) : null}
                <span>{did}</span>
              </span>
              {item.from && item.via ? <Aside>{fill(copy.via, { agent: item.via })}</Aside> : null}
              {item.place && item.place !== headline ? <Aside>{item.place}</Aside> : null}
            </p>
          </div>
          <Target
            className="line-clamp-2 break-words font-medium text-sm leading-6 hover:underline"
            item={item}
          >
            {headline}
          </Target>
          {detail ? (
            <p className="line-clamp-2 break-words text-muted-foreground text-sm leading-5">
              {detail}
            </p>
          ) : null}
        </div>
        <div className="flex min-w-0 items-center gap-3 max-sm:w-full max-sm:pl-11">
          {state ? <StateChip state={state} /> : null}
          {whenText(item, words)}
          <span className="flex shrink-0 items-center gap-2 max-sm:ml-auto">
            {act === "reply" && item.comment ? (
              <Button
                disabled={acts.isPending}
                onClick={() => acts.mutate("got-it")}
                size="sm"
                title={copy.gotItHint}
                type="button"
                variant="outline"
              >
                {copy.gotIt}
              </Button>
            ) : null}
            {isHere ? (
              <Button
                disabled={acts.isPending}
                onClick={() => acts.mutate(act)}
                size="sm"
                type="button"
              >
                {button}
              </Button>
            ) : waitingTarget(item) ? (
              <Button asChild size="sm">
                <Target item={item}>{button}</Target>
              </Button>
            ) : null}
          </span>
        </div>
      </div>
      {acts.error && !isAlreadyTaken(acts.error) ? (
        <TaskProblem>{whyFailed(acts.error, copy.failed)}</TaskProblem>
      ) : null}
    </li>
  );
}

/** One thing the reader waits for, or has an answer to: a single line. */
export function AnswerRow({ hasAnswer, item }: { hasAnswer: boolean; item: WaitingItemVO }) {
  const words = useWaitingCopy();
  const { copy, nameOf, taskCopy } = words;
  const { detail, headline, state } = describeAnswer(
    item,
    nameOf(item.from),
    copy,
    taskCopy,
    hasAnswer,
  );
  return (
    <li data-waiting={item.kind}>
      <Target
        className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 transition-colors hover:bg-accent/25"
        item={item}
      >
        <Face className="size-6" item={item} within />
        <span className="min-w-40 flex-1 truncate text-sm">
          {headline}
          {detail ? <span className="text-muted-foreground"> {detail}</span> : null}
        </span>
        {item.place ? (
          <span className="max-w-40 truncate text-muted-foreground text-xs max-sm:hidden">
            {item.place}
          </span>
        ) : null}
        {dueText(item, words)}
        {state ? <StateChip state={state} /> : null}
      </Target>
    </li>
  );
}
