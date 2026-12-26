"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { hasApiKeyLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { ScheduleLastRun, ScheduleVO } from "busabase-contract/domains/workflow/schedules";
import { Button } from "kui/button";
import { Skeleton } from "kui/skeleton";
import {
  CalendarClock,
  CircleCheck,
  CircleX,
  Clock3,
  FolderClosed,
  Hourglass,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  SquareArrowOutUpRight,
  TriangleAlert,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { type CoreI18nMessages, fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import { useFolderScope } from "../../dashboard/components/folder-mode-router";
import { EmptyState } from "../../dashboard/components/primitives";
import { useWorkspacePermissionLevel } from "../../dashboard/components/split-submit-button";
import { formatDetailTime, formatRelativeTime } from "../../dashboard/helpers/format";
import { mergeSearchIntoHref } from "../../dashboard/helpers/link-search";
import { useIsAnonymousVisitor } from "../../dashboard/visitor-context";
import {
  agentNamesBySlug,
  agentWaitLabel,
  defaultScheduleDraft,
  describeScheduleWhat,
  describeScheduleWhen,
  formatRunDuration,
  formatTimeUntil,
  isScheduleRunUnfinished,
  type ScheduleFormDraft,
  scheduleDraftFromVO,
  workflowRunHref,
} from "../utils/schedule-view";
import { ScheduleFormDialog } from "./schedule-form";

interface Props {
  orpc: BusabaseQueryUtils;
}

type Copy = CoreI18nMessages["schedules"];

/** Poll while a run on screen has not finished, so its result shows up by itself. */
const UNFINISHED_POLL_MS = 5_000;
/** Relative times ("in 3 minutes") move on this often. */
const CLOCK_TICK_MS = 30_000;
/** Failure text longer than this is cut, with the rest one click away. */
const ERROR_PREVIEW_CHARS = 140;
const FINISHED_RUN_STATUSES = new Set<ScheduleLastRun["status"]>([
  "completed",
  "failed",
  "cancelled",
]);

const rowKey = (item: ScheduleVO) => `${item.workflowNodeId}:${item.triggerNodeId}`;

/** Keep the page's query string, and put the fragment back after it. */
const withSearch = (href: string, search: string) => {
  const hashAt = href.indexOf("#");
  const path = hashAt === -1 ? href : href.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : href.slice(hashAt);
  return `${mergeSearchIntoHref(path, search)}${hash}`;
};

interface FormState {
  /** Changes every time the form opens, so it starts from its own values. */
  session: number;
  schedule: ScheduleVO | null;
  draft: ScheduleFormDraft;
}

/**
 * The space's timed work in one place: every workflow that runs on a schedule,
 * when it runs next, what it does, whose access it uses, and how its latest run
 * went, with the few things a person does from here (pause, run now, retry,
 * change). A schedule extended on its canvas is opened there instead.
 */
export function SchedulesPage({ orpc }: Props) {
  const messages = useCoreI18n();
  const copy = messages.schedules;
  const locale = useCoreLocale();
  const search = useSearch();
  const [, navigate] = useLocation();
  const folderScope = useFolderScope();
  const isAnonymous = useIsAnonymousVisitor();
  const permissionLevel = useWorkspacePermissionLevel();
  const canCreate = !isAnonymous && hasApiKeyLevel(permissionLevel, "changeRequest");
  const [now, setNow] = useState(() => new Date());
  const [form, setForm] = useState<FormState | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  const listOptions = orpc.schedules.list.queryOptions({ input: {} });
  const listQuery = useQuery({
    ...listOptions,
    refetchInterval: (query) =>
      query.state.data?.items.some(
        (item) => item.lastRun && isScheduleRunUnfinished(item.lastRun.status),
      )
        ? UNFINISHED_POLL_MS
        : false,
  });
  const items = listQuery.data?.items ?? [];
  const catalogQuery = useQuery({
    ...orpc.agents.catalog.queryOptions(),
    enabled: items.some((item) => item.action?.kind === "agent"),
  });
  const skillsQuery = useQuery({
    ...orpc.nodes.list.queryOptions({ input: { types: ["skill"] } }),
    enabled: items.some((item) => item.action?.kind === "agent" && item.action.skillNodeId),
  });
  const names = useMemo(
    () => ({
      agents: agentNamesBySlug(catalogQuery.data ?? []),
      skills: Object.fromEntries((skillsQuery.data ?? []).map((skill) => [skill.id, skill.name])),
    }),
    [catalogQuery.data, skillsQuery.data],
  );

  const openCreate = () =>
    setForm((current) => ({
      session: (current?.session ?? 0) + 1,
      schedule: null,
      draft: defaultScheduleDraft(folderScope?.id ?? ""),
    }));
  const openEdit = (item: ScheduleVO) =>
    setForm((current) => ({
      session: (current?.session ?? 0) + 1,
      schedule: item,
      draft: scheduleDraftFromVO(item),
    }));
  const go = (href: string) => navigate(withSearch(href, search));

  return (
    // `h-full` + `min-h-0`: the dashboard mounts a view into a block slot, so a
    // view that only sets `flex-1` is silently cropped with no scrollbar.
    <section className="flex h-full min-h-0 flex-col" data-dashboard-scroll="schedules">
      <header className="shrink-0 border-border border-b px-4 py-4 md:px-6">
        <div className="flex flex-wrap items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-muted/40 text-muted-foreground">
            <CalendarClock className="size-4.5" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="font-semibold text-foreground text-lg">{copy.title}</h1>
            <p className="mt-0.5 max-w-3xl text-muted-foreground text-sm">{copy.description}</p>
            {/* Secondary: one line that opens, not a paragraph in the way. */}
            <button
              aria-expanded={helpOpen}
              className="mt-1 text-primary text-xs hover:underline"
              data-schedules-help-toggle=""
              onClick={() => setHelpOpen((open) => !open)}
              type="button"
            >
              {copy.helpToggle}
            </button>
            {helpOpen ? (
              <p
                className="mt-1 max-w-3xl text-muted-foreground text-xs leading-relaxed"
                data-schedules-help=""
              >
                {copy.helpBody}
              </p>
            ) : null}
          </div>
          {canCreate && items.length > 0 ? (
            <Button data-schedules-new="" onClick={openCreate} size="sm" type="button">
              <Plus className="size-3.5" />
              {copy.newSchedule}
            </Button>
          ) : null}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-6">
        {listQuery.isPending ? (
          <SchedulesSkeleton label={messages.common.loadingPlain} />
        ) : listQuery.isError ? (
          <div
            className="flex flex-wrap items-center gap-3 border border-destructive/40 bg-destructive/5 px-3 py-2 text-destructive text-sm"
            data-schedules-error=""
            role="alert"
          >
            <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 break-words">
              {presentCoreError(messages, locale, listQuery.error, copy.loadFailed)}
            </span>
            <Button onClick={() => listQuery.refetch()} size="sm" type="button" variant="outline">
              {copy.retryLoad}
            </Button>
          </div>
        ) : items.length === 0 ? (
          <div data-schedules-empty="">
            <EmptyState
              action={
                canCreate ? (
                  <Button data-schedules-new="" onClick={openCreate} type="button">
                    <Plus className="size-4" />
                    {copy.newSchedule}
                  </Button>
                ) : undefined
              }
              body={copy.emptyBody}
              icon={CalendarClock}
              title={copy.emptyTitle}
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[56rem] border-collapse text-sm" data-schedules-table="">
              <thead>
                <tr className="border-border border-b text-left text-muted-foreground text-xs">
                  <th className="whitespace-nowrap py-2 pr-3 font-medium">{copy.colName}</th>
                  <th className="whitespace-nowrap py-2 pr-3 font-medium">{copy.colWhen}</th>
                  <th className="whitespace-nowrap py-2 pr-3 font-medium">{copy.colWhat}</th>
                  <th className="whitespace-nowrap py-2 pr-3 font-medium">{copy.colNextRun}</th>
                  <th className="whitespace-nowrap py-2 pr-3 font-medium">{copy.colLastResult}</th>
                  <th className="whitespace-nowrap py-2 pr-3 font-medium">{copy.colRunsAs}</th>
                  <th className="py-2 font-medium">
                    <span className="sr-only">{copy.colActions}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <ScheduleRow
                    copy={copy}
                    go={go}
                    item={item}
                    key={rowKey(item)}
                    locale={locale}
                    names={names}
                    now={now}
                    onEdit={() => openEdit(item)}
                    orpc={orpc}
                    search={search}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {form ? (
        <ScheduleFormDialog
          initialDraft={form.draft}
          key={form.session}
          onOpenCanvas={(workflowNodeId) => {
            setForm(null);
            go(`/workflow/${encodeURIComponent(workflowNodeId)}`);
          }}
          onOpenChange={(open) => {
            if (!open) setForm(null);
          }}
          open
          orpc={orpc}
          schedule={form.schedule}
        />
      ) : null}
    </section>
  );
}

function SchedulesSkeleton({ label }: { label: string }) {
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className="grid gap-2"
      data-schedules-loading=""
      role="status"
    >
      {["a", "b", "c"].map((key) => (
        <div className="flex items-center gap-4 border-border border-b py-3" key={key}>
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 flex-1" />
        </div>
      ))}
    </div>
  );
}

interface RowProps {
  orpc: BusabaseQueryUtils;
  item: ScheduleVO;
  copy: Copy;
  locale: string;
  now: Date;
  names: { agents: Record<string, string>; skills: Record<string, string> };
  search: string;
  go: (href: string) => void;
  onEdit: () => void;
}

function ScheduleRow({ orpc, item, copy, locale, now, names, search, go, onEdit }: RowProps) {
  const messages = useCoreI18n();
  const queryClient = useQueryClient();
  // Said about one run, and only until that run shows here as finished.
  const [notice, setNotice] = useState<{ text: string; runId: string } | null>(null);
  const noticeShown =
    notice &&
    !(item.lastRun?.runId === notice.runId && FINISHED_RUN_STATUSES.has(item.lastRun.status))
      ? notice.text
      : null;
  const listKey = orpc.schedules.key();
  const refresh = () => void queryClient.invalidateQueries({ queryKey: listKey });
  // A schedule shows once per schedule trigger: put the answer into every row of this workflow.
  const applySchedule = (saved: ScheduleVO) =>
    queryClient.setQueryData(orpc.schedules.list.queryOptions({ input: {} }).queryKey, (current) =>
      current
        ? {
            ...current,
            items: current.items.map((entry) =>
              entry.workflowNodeId === saved.workflowNodeId
                ? entry.triggerNodeId === saved.triggerNodeId
                  ? saved
                  : { ...entry, paused: saved.paused, runsAs: saved.runsAs }
                : entry,
            ),
          }
        : current,
    );
  const pauseMutation = useMutation({
    ...orpc.schedules.pause.mutationOptions(),
    onSuccess: applySchedule,
    onSettled: refresh,
  });
  const resumeMutation = useMutation({
    ...orpc.schedules.resume.mutationOptions(),
    onSuccess: applySchedule,
    onSettled: refresh,
  });
  const startMutation = useMutation({
    ...orpc.workflows.start.mutationOptions(),
    onSuccess: (run) => setNotice({ text: copy.runStarted, runId: run.id }),
    onSettled: refresh,
  });
  const retryMutation = useMutation({
    ...orpc.workflows.retry.mutationOptions(),
    onSuccess: (run) => setNotice({ text: copy.retryStarted, runId: run.id }),
    onSettled: refresh,
  });
  const busy =
    pauseMutation.isPending ||
    resumeMutation.isPending ||
    startMutation.isPending ||
    retryMutation.isPending;
  const actionError =
    pauseMutation.error ?? resumeMutation.error ?? startMutation.error ?? retryMutation.error;
  const reset = () => {
    setNotice(null);
    pauseMutation.reset();
    resumeMutation.reset();
    startMutation.reset();
    retryMutation.reset();
  };

  const when = describeScheduleWhen(item.schedule, locale, copy, now);
  const what = describeScheduleWhat(item, copy, names);
  const workflowHref = withSearch(`/workflow/${encodeURIComponent(item.workflowNodeId)}`, search);

  return (
    <tr
      className="border-border/60 border-b align-top"
      data-paused={item.paused ? "true" : "false"}
      data-schedule-row={item.workflowNodeId}
    >
      <td className="max-w-56 py-3 pr-3">
        {item.simple && item.canEdit ? (
          <button
            className="text-left font-medium text-foreground hover:underline"
            data-schedule-name-link="form"
            onClick={onEdit}
            title={copy.openSimpleHint}
            type="button"
          >
            {item.name}
          </button>
        ) : (
          <Link
            className="font-medium text-foreground hover:underline"
            data-schedule-name-link="canvas"
            href={workflowHref}
          >
            {item.name}
          </Link>
        )}
        <span className="mt-0.5 flex items-center gap-1 text-muted-foreground text-xs">
          <FolderClosed aria-hidden="true" className="size-3 shrink-0" />
          <span className="truncate">{item.parentName ?? copy.rootFolder}</span>
        </span>
      </td>
      <td className="py-3 pr-3" data-schedule-when="">
        <span className="text-foreground">{when.text}</span>
        {when.zone ? (
          <span className="ml-1 text-muted-foreground text-xs" title={when.zoneName ?? undefined}>
            ({when.zone})
          </span>
        ) : null}
      </td>
      <td className="max-w-64 py-3 pr-3 text-foreground" data-schedule-what="">
        <span className="line-clamp-2 break-words" title={what}>
          {what}
        </span>
      </td>
      <td className="py-3 pr-3" data-schedule-next="">
        {item.paused ? (
          <span className="inline-flex items-center gap-1 border border-border bg-muted px-1.5 py-0.5 font-medium text-muted-foreground text-xs">
            <Pause aria-hidden="true" className="size-3" />
            {copy.paused}
          </span>
        ) : item.nextRunAt ? (
          <time className="grid" dateTime={item.nextRunAt}>
            <span className="text-foreground">{formatTimeUntil(item.nextRunAt, locale, now)}</span>
            <span className="text-muted-foreground text-xs">
              {formatDetailTime(item.nextRunAt, locale)}
            </span>
          </time>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      <td className="max-w-72 py-3 pr-3" data-schedule-last="">
        <LastRunCell
          copy={copy}
          go={go}
          lastRun={item.lastRun}
          locale={locale}
          now={now}
          workflowNodeId={item.workflowNodeId}
        />
      </td>
      <td className="py-3 pr-3 text-foreground" data-schedule-runs-as="">
        {item.runsAs.name ?? item.runsAs.id}
      </td>
      <td className="py-3">
        <div className="flex flex-wrap justify-end gap-1">
          {item.canEdit ? (
            <>
              {item.paused ? (
                <RowButton
                  disabled={busy}
                  icon={<Play className="size-3.5" />}
                  label={copy.resume}
                  marker="resume"
                  onClick={() => {
                    reset();
                    resumeMutation.mutate({ nodeId: item.workflowNodeId });
                  }}
                />
              ) : (
                <RowButton
                  disabled={busy}
                  icon={<Pause className="size-3.5" />}
                  label={copy.pause}
                  marker="pause"
                  onClick={() => {
                    reset();
                    pauseMutation.mutate({ nodeId: item.workflowNodeId });
                  }}
                />
              )}
              <RowButton
                disabled={busy}
                icon={<Play className="size-3.5" />}
                label={copy.runNow}
                marker="run-now"
                onClick={() => {
                  reset();
                  startMutation.mutate({ nodeId: item.workflowNodeId });
                }}
              />
              {item.lastRun?.status === "failed" ? (
                <RowButton
                  disabled={busy}
                  icon={<RotateCcw className="size-3.5" />}
                  label={copy.retryRun}
                  marker="retry"
                  onClick={() => {
                    if (!item.lastRun) return;
                    reset();
                    retryMutation.mutate({ runId: item.lastRun.runId });
                  }}
                  title={copy.retryRunHint}
                />
              ) : null}
              {item.simple ? (
                <RowButton
                  disabled={busy}
                  icon={<Pencil className="size-3.5" />}
                  label={copy.open}
                  marker="open"
                  onClick={onEdit}
                  title={copy.openSimpleHint}
                />
              ) : (
                <RowButton
                  icon={<SquareArrowOutUpRight className="size-3.5" />}
                  label={copy.open}
                  marker="open-canvas"
                  onClick={() => go(`/workflow/${encodeURIComponent(item.workflowNodeId)}`)}
                  title={copy.openCanvasHint}
                />
              )}
            </>
          ) : null}
        </div>
        {noticeShown ? (
          <p
            className="mt-1 text-right text-muted-foreground text-xs"
            data-schedule-notice=""
            role="status"
          >
            {noticeShown}
          </p>
        ) : null}
        {actionError ? (
          <p
            className="mt-1 break-words text-right text-destructive text-xs"
            data-schedule-action-error=""
            role="alert"
          >
            {presentCoreError(messages, locale, actionError, copy.actionFailed)}
          </p>
        ) : null}
      </td>
    </tr>
  );
}

function RowButton({
  icon,
  label,
  marker,
  onClick,
  disabled,
  title,
}: {
  icon: ReactNode;
  label: string;
  marker: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <Button
      className="h-7 gap-1 px-2 text-xs"
      data-schedule-action={marker}
      disabled={disabled}
      onClick={onClick}
      size="sm"
      title={title}
      type="button"
      variant="ghost"
    >
      {icon}
      {label}
    </Button>
  );
}

function LastRunCell({
  lastRun,
  copy,
  locale,
  now,
  workflowNodeId,
  go,
}: {
  lastRun: ScheduleLastRun | null;
  copy: Copy;
  locale: string;
  now: Date;
  workflowNodeId: string;
  go: (href: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!lastRun) {
    return (
      <span className="text-muted-foreground" data-last-run-status="none">
        {copy.notRunYet}
      </span>
    );
  }
  const ago = formatRelativeTime(lastRun.updatedAt, locale, now);
  const runLink = (label: string) => (
    <button
      className="justify-self-start text-left text-primary text-xs hover:underline"
      data-schedule-open-run={lastRun.runId}
      onClick={() => go(workflowRunHref(workflowNodeId, lastRun.runId))}
      type="button"
    >
      {label}
    </button>
  );

  if (lastRun.status === "completed") {
    const duration = formatRunDuration(lastRun.startedAt, lastRun.updatedAt, locale);
    return (
      <span className="grid gap-0.5" data-last-run-status="completed">
        <span className="flex items-center gap-1.5 text-foreground">
          <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-primary" />
          {copy.lastCompleted}
        </span>
        <span className="text-muted-foreground text-xs">
          <time dateTime={lastRun.updatedAt} title={formatDetailTime(lastRun.updatedAt, locale)}>
            {ago}
          </time>
          {duration ? ` · ${fmt(copy.lastTook, { duration })}` : null}
        </span>
        {runLink(copy.openRun)}
      </span>
    );
  }

  if (lastRun.status === "failed") {
    const error = lastRun.error ?? "";
    const long = error.length > ERROR_PREVIEW_CHARS;
    return (
      <span className="grid gap-0.5" data-last-run-status="failed">
        <span className="flex items-center gap-1.5 text-destructive">
          <CircleX aria-hidden="true" className="size-4 shrink-0" />
          {copy.lastFailed}
          <time
            className="text-muted-foreground text-xs"
            dateTime={lastRun.updatedAt}
            title={formatDetailTime(lastRun.updatedAt, locale)}
          >
            {ago}
          </time>
        </span>
        {error ? (
          <span
            className="whitespace-pre-wrap break-words text-destructive/90 text-xs"
            data-last-run-error=""
            title={error}
          >
            {long && !expanded ? `${error.slice(0, ERROR_PREVIEW_CHARS).trimEnd()}…` : error}
          </span>
        ) : null}
        <span className="flex flex-wrap gap-x-3">
          {long ? (
            <button
              className="text-muted-foreground text-xs hover:underline"
              data-last-run-error-toggle=""
              onClick={() => setExpanded((open) => !open)}
              type="button"
            >
              {expanded ? copy.showLess : copy.showMore}
            </button>
          ) : null}
          {runLink(copy.openRun)}
        </span>
      </span>
    );
  }

  if (lastRun.status === "cancelled") {
    return (
      <span className="grid gap-0.5 text-muted-foreground" data-last-run-status="cancelled">
        {copy.lastCancelled}
        <time className="text-xs" dateTime={lastRun.updatedAt}>
          {ago}
        </time>
        {runLink(copy.openRun)}
      </span>
    );
  }

  // Not finished: queued, running, or paused on a Wait, an approval, or an agent.
  const permission = lastRun.agentWait === "permission" || lastRun.status === "waiting_approval";
  const label = lastRun.agentWait
    ? agentWaitLabel(lastRun.agentWait, copy)
    : lastRun.status === "queued"
      ? copy.lastQueued
      : lastRun.status === "running"
        ? copy.lastRunning
        : lastRun.status === "waiting_approval"
          ? copy.lastWaitingApproval
          : copy.lastWaiting;
  const Icon = permission ? Hourglass : Clock3;
  return (
    <span className="grid gap-0.5" data-last-run-status={lastRun.status}>
      <span
        className={`flex items-center gap-1.5 ${permission ? "font-medium text-primary" : "text-foreground"}`}
        data-last-run-wait={lastRun.agentWait ?? undefined}
      >
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        {label}
      </span>
      <span className="text-muted-foreground text-xs">
        {fmt(copy.startedAgo, { time: formatRelativeTime(lastRun.startedAt, locale, now) })}
      </span>
      {permission ? runLink(copy.openRunToConfirm) : runLink(copy.openRun)}
    </span>
  );
}
