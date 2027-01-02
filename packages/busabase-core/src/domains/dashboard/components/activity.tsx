import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import {
  CheckCircle2,
  ChevronRight,
  Eye,
  GitCommitHorizontal,
  Loader2,
  type LucideIcon,
  MessageSquareText,
  PencilLine,
} from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { type ReactNode, useMemo } from "react";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import { PersonLink } from "../../people/components/person-name";
import {
  type ActivityEvent,
  type ActivityEventTone,
  buildActivityEventFromItem,
} from "../helpers/activity-events";
import { formatFullTime, formatRelativeTime } from "../helpers/format";
import { ShimmerSkeleton as Skeleton } from "./shimmer-skeleton";
import { InboxListSkeleton } from "./skeletons";
import { SourceAttributionInline } from "./source-attribution";

export type { ActivityEvent, ActivityEventTone } from "../helpers/activity-events";

const activityAvatarTone: Record<ActivityEventTone, string> = {
  audit: "border-border bg-muted/40 text-muted-foreground",
  commit: "border-border bg-muted/40 text-muted-foreground",
  change_request: "border-review/35 bg-review/17 text-review-strong dark:text-review-soft",
  operation: "border-border bg-muted/40 text-muted-foreground",
  record: "border-merged/35 bg-merged/17 text-merged-strong dark:text-merged-soft",
};

const activityIconTone: Record<ActivityEventTone, string> = {
  audit: "border-border bg-card text-muted-foreground",
  commit: "border-border bg-card text-muted-foreground",
  change_request: "border-review/35 bg-card text-review-strong dark:text-review-soft",
  operation: "border-border bg-card text-muted-foreground",
  record: "border-merged/35 bg-card text-merged-strong dark:text-merged-soft",
};

const activityIcons = {
  audit: Eye,
  change_request: MessageSquareText,
  commit: GitCommitHorizontal,
  operation: PencilLine,
  record: CheckCircle2,
} satisfies Record<ActivityEventTone, LucideIcon>;

const getInitials = (value: string) => {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return "U";
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0].slice(0, 1)}${parts[1].slice(0, 1)}`.toUpperCase();
};

function ActivityAvatar({ event }: { event: ActivityEvent }) {
  const Icon = activityIcons[event.tone];

  return (
    <div className="relative z-10 mt-0.5 size-10 shrink-0 rounded-full bg-card">
      <div
        className={`flex size-10 items-center justify-center overflow-hidden rounded-full border text-xs font-semibold ${activityAvatarTone[event.tone]}`}
      >
        {event.actorImage ? (
          <img
            alt=""
            aria-hidden="true"
            className="size-full object-cover"
            src={event.actorImage}
          />
        ) : (
          <span>{getInitials(event.actorName)}</span>
        )}
      </div>
      <span
        className={`-bottom-0.5 -right-0.5 absolute flex size-4 items-center justify-center rounded-full border ${activityIconTone[event.tone]}`}
      >
        <Icon aria-hidden="true" size={10} strokeWidth={2.4} />
      </span>
    </div>
  );
}

function ActivityProvenanceByline({ event }: { event: ActivityEvent }) {
  if (!event.provenance?.byline) {
    return null;
  }

  return (
    <SourceAttributionInline
      channelLabel={event.provenance.channelLabel}
      className="mt-1 text-muted-foreground text-xs leading-5"
      credentialLabel={event.provenance.credentialLabel}
      leadingVia
    />
  );
}

/** The row as a link, or as plain text when the event has nothing to open. */
function ActivityRowShell({
  children,
  className,
  href,
  linkClassName,
}: {
  children: ReactNode;
  className: string;
  href: string | null;
  linkClassName: string;
}) {
  return href ? (
    <Link className={`${className} ${linkClassName}`} href={href}>
      {children}
    </Link>
  ) : (
    <div className={className}>{children}</div>
  );
}

export function ActivityRow({ event }: { event: ActivityEvent }) {
  const locale = useCoreLocale();

  return (
    <ActivityRowShell
      className="group block rounded-md px-2 text-sm"
      href={event.href}
      linkClassName="transition-colors hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
    >
      <div className="flex min-w-0 gap-3">
        <div className="relative flex w-11 shrink-0 justify-center pt-3">
          <span
            aria-hidden="true"
            className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border/60 transition-colors group-hover:bg-border"
          />
          <PersonLink isRepeated person={event.actor} within={Boolean(event.href)}>
            <ActivityAvatar event={event} />
          </PersonLink>
        </div>
        <div
          className={`min-w-0 flex-1 border-border/50 border-b py-3.5 pr-2 transition-colors group-last:border-b-0 ${event.href ? "group-hover:border-transparent" : ""}`}
        >
          <div className="flex min-w-0 items-start gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                <SourceAttributionInline
                  className="max-w-full font-semibold text-foreground"
                  owner={
                    <PersonLink
                      className="underline-offset-2 [a&]:hover:underline"
                      person={event.actor}
                      within={Boolean(event.href)}
                    >
                      {event.actorName}
                    </PersonLink>
                  }
                />
                <span className="text-muted-foreground">{event.actionLabel}</span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1 pt-0.5 text-muted-foreground text-xs">
              {/* Relative time, like the compact panel below: a mono date with seconds
                  took half the row on a phone and pushed the action onto two lines.
                  The exact time stays one hover away. */}
              <time dateTime={event.timestamp} title={formatFullTime(event.timestamp, locale)}>
                {formatRelativeTime(event.timestamp, locale)}
              </time>
              {/* Kept in place when there is nothing to open, so the times line up. */}
              <ChevronRight
                aria-hidden="true"
                className={`shrink-0 transition-colors group-hover:text-foreground ${event.href ? "" : "invisible"}`}
                size={14}
              />
            </div>
          </div>
          <div className="mt-1.5 line-clamp-2 font-semibold leading-5">{event.title}</div>
          {event.body ? (
            <p className="mt-1 line-clamp-2 text-muted-foreground text-xs leading-5">
              {event.body}
            </p>
          ) : null}
          <ActivityProvenanceByline event={event} />
          {event.sourceLabel ? (
            <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
              <span className="min-w-0 truncate">{event.sourceLabel}</span>
            </div>
          ) : null}
        </div>
      </div>
    </ActivityRowShell>
  );
}

/**
 * A single node's raw activity stream (no version-number aggregation), reusing
 * `ActivityRow` so it looks identical to the global feed on `/activity` and
 * on `home.tsx`. Backed by `activity.listForNode` — a flat, newest-first list,
 * not the global feed's keyset pagination.
 */
export function NodeActivityPanel({ nodeId, orpc }: { nodeId: string; orpc: BusabaseQueryUtils }) {
  const messages = useCoreI18n();
  const activityQuery = useQuery(
    orpc.activity.listForNode.queryOptions({ input: { nodeId, limit: 50 } }),
  );
  const activityEvents = useMemo(
    () =>
      (activityQuery.data ?? [])
        .map((item) => buildActivityEventFromItem(item, messages))
        .filter((event): event is ActivityEvent => event !== null),
    [activityQuery.data, messages],
  );

  if (activityQuery.isPending) {
    return <InboxListSkeleton />;
  }

  if (activityEvents.length === 0) {
    return (
      <p className="px-2 py-3 text-muted-foreground text-sm">
        {messages.nodeDetail.activityEmptyBody}
      </p>
    );
  }

  return (
    <div className="rounded-lg border border-border/60 px-1 py-1">
      {activityEvents.map((event) => (
        <ActivityRow event={event} key={event.id} />
      ))}
    </div>
  );
}

/**
 * The last few events for one node, sized for the Settings → Info tab.
 * Same `activity.listForNode` feed as `NodeActivityPanel`, just a short list:
 * who did it, what it was, and when. The first row is the latest activity.
 */
export function NodeActivitySummary({
  activityHref,
  limit = 5,
  nodeId,
  orpc,
}: {
  activityHref: string | null;
  limit?: number;
  nodeId: string;
  orpc: BusabaseQueryUtils;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const activityQuery = useQuery(
    orpc.activity.listForNode.queryOptions({ input: { nodeId, limit } }),
  );
  const activityEvents = useMemo(
    () =>
      (activityQuery.data ?? [])
        .map((item) => buildActivityEventFromItem(item, messages))
        .filter((event): event is ActivityEvent => event !== null),
    [activityQuery.data, messages],
  );

  return (
    <section className="mt-4 border-border/60 border-t pt-4">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="font-medium text-muted-foreground text-xs">
          {messages.nodeDetail.recentActivity}
        </h2>
        {activityHref ? (
          <Link
            className="shrink-0 text-primary text-xs underline-offset-2 hover:underline"
            href={activityHref}
          >
            {messages.nodeDetail.viewAllActivity}
          </Link>
        ) : null}
      </div>
      {activityQuery.isPending ? (
        <div className="space-y-2" aria-hidden>
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-3/5" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ) : activityQuery.isError ? (
        <p className="text-muted-foreground text-xs">
          {presentCoreError(messages, locale, activityQuery.error, messages.share.failed)}
        </p>
      ) : activityEvents.length === 0 ? (
        <p className="text-muted-foreground text-xs">{messages.nodeDetail.activityEmptyBody}</p>
      ) : (
        <div className="flex flex-col">
          {activityEvents.map((event) => {
            const detail = event.title && event.title !== event.actionLabel ? event.title : null;
            return (
              <ActivityRowShell
                className="flex min-w-0 items-baseline justify-between gap-3 rounded-md px-1 py-1.5 text-xs"
                href={event.href}
                key={event.id}
                linkClassName="hover:bg-accent/40"
              >
                <span className="min-w-0 truncate">
                  <PersonLink
                    className="font-medium text-foreground underline-offset-2 [a&]:hover:underline"
                    person={event.actor}
                    within={Boolean(event.href)}
                  >
                    {event.actorName}
                  </PersonLink>
                  <span className="text-muted-foreground"> {event.actionLabel}</span>
                  {detail ? <span className="text-foreground/80"> · {detail}</span> : null}
                </span>
                <time
                  className="shrink-0 text-muted-foreground"
                  dateTime={event.timestamp}
                  title={formatFullTime(event.timestamp, locale)}
                >
                  {formatRelativeTime(event.timestamp, locale)}
                </time>
              </ActivityRowShell>
            );
          })}
        </div>
      )}
    </section>
  );
}

/**
 * Full-page wrapper around `NodeActivityPanel`, for the routed
 * `/{type}/:slug/activity` (and `/base/:slug/activity`) sub-page — the
 * "•••" menu's Activity item navigates here instead of opening a popover.
 * Same header/scroll-container shape as `ActivityView` (the global
 * `/activity` feed) in `inbox.tsx`, just scoped to one node.
 */
export function NodeActivityView({
  nodeId,
  orpc,
  breadcrumb,
}: {
  nodeId: string;
  orpc: BusabaseQueryUtils;
  breadcrumb?: string;
}) {
  const messages = useCoreI18n();

  return (
    <section className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex items-center justify-between gap-4 border-b px-5 py-2.5">
        <div className="font-medium text-sm">
          {breadcrumb
            ? `${breadcrumb} · ${messages.nodeDetail.activity}`
            : messages.nodeDetail.activity}
        </div>
      </div>
      <div
        className="min-h-0 flex-1 overflow-auto px-4 py-4 sm:px-5"
        data-dashboard-scroll="activity"
      >
        <NodeActivityPanel nodeId={nodeId} orpc={orpc} />
      </div>
    </section>
  );
}

/**
 * Record-scoped mirror of `NodeActivityPanel` — backed by
 * `activity.listForRecordPaged` instead of `activity.listForNode`. Same reuse of
 * `ActivityRow`/`buildActivityEventFromItem`, just a different query.
 */
export function RecordActivityPanel({
  recordId,
  orpc,
}: {
  recordId: string;
  orpc: BusabaseQueryUtils;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const activityQuery = useInfiniteQuery({
    ...orpc.activity.listForRecordPaged.infiniteOptions({
      input: (pageParam: string | undefined) => ({ recordId, limit: 50, cursor: pageParam }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    }),
  });
  const activityEvents = useMemo(
    () =>
      (activityQuery.data?.pages.flatMap((page) => page.items) ?? [])
        .map((item) => buildActivityEventFromItem(item, messages))
        .filter((event): event is ActivityEvent => event !== null),
    [activityQuery.data, messages],
  );

  if (activityQuery.isPending) {
    return <InboxListSkeleton />;
  }

  if (activityEvents.length === 0 && !activityQuery.error) {
    return (
      <p className="px-2 py-3 text-muted-foreground text-sm">
        {messages.nodeDetail.activityEmptyBody}
      </p>
    );
  }

  return (
    <div>
      {activityEvents.map((event) => (
        <ActivityRow event={event} key={event.id} />
      ))}
      {activityQuery.error ? (
        <div role="alert" className="px-2 py-3 text-rejected-strong text-sm">
          {presentCoreError(
            messages,
            locale,
            activityQuery.error,
            messages.recordView.failedLoadHistory,
          )}
          <button
            className="ml-2 text-foreground underline"
            type="button"
            onClick={() =>
              activityQuery.isFetchNextPageError
                ? void activityQuery.fetchNextPage()
                : void activityQuery.refetch()
            }
          >
            {messages.inbox.retry}
          </button>
        </div>
      ) : null}
      {activityQuery.hasNextPage && !activityQuery.isFetchNextPageError ? (
        <button
          className="mx-auto mt-3 flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm hover:bg-accent disabled:opacity-60"
          disabled={activityQuery.isFetchingNextPage}
          onClick={() => void activityQuery.fetchNextPage()}
          type="button"
        >
          {activityQuery.isFetchingNextPage ? (
            <Loader2 aria-hidden className="animate-spin" size={14} />
          ) : null}
          {messages.search.loadMore}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Full-page wrapper around `RecordActivityPanel`, for the routed
 * `/base/:slug/:recordId/activity` sub-page — reached from the Record
 * detail view's "•••" menu, same pattern as `NodeActivityView`.
 */
export function RecordActivityView({
  recordId,
  orpc,
  breadcrumb,
}: {
  recordId: string;
  orpc: BusabaseQueryUtils;
  breadcrumb?: string;
}) {
  const messages = useCoreI18n();

  return (
    <section className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex items-center justify-between gap-4 border-b px-5 py-2.5">
        <div className="font-medium text-sm">
          {breadcrumb
            ? `${breadcrumb} · ${messages.nodeDetail.activity}`
            : messages.nodeDetail.activity}
        </div>
      </div>
      <div
        className="min-h-0 flex-1 overflow-auto px-4 py-4 sm:px-5"
        data-dashboard-scroll="activity"
      >
        <RecordActivityPanel orpc={orpc} recordId={recordId} />
      </div>
    </section>
  );
}
