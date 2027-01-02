"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { ChangeRequestVO } from "busabase-contract/types";
import { BookOpen, ChevronRight, Sparkles } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { type ReactNode, useMemo, useSyncExternalStore } from "react";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { AppLauncherGrid } from "../../airapp/components/app-launcher";
import { SpaceWelcomeCard } from "../../space-welcome/components/space-welcome-card";
import { useSpaceWelcome } from "../../space-welcome/hooks/use-space-welcome";
import { HomeWeek, useNextDays } from "../../tasks/components/home-week";
import { useStandBack } from "../../tasks/hooks/use-stand-back";
import { HomeWaiting } from "../../waiting/components/home-waiting";
import { useWaiting } from "../../waiting/hooks/use-waiting";
import {
  type ActivityEvent,
  buildActivityEventFromItem,
  MOST_REPEATS,
  withoutRepeats,
} from "../helpers/activity-events";
import {
  getChangeRequestScopeName,
  getChangeRequestTitle,
  statusTone,
} from "../helpers/change-request";
import { changeListHref } from "../helpers/change-request-lists";
import { formatListTime } from "../helpers/format";
import {
  HOME_ACTIVITY_PREVIEW_COUNT,
  HOME_PENDING_PREVIEW_COUNT,
  HOME_RECENT_APPS_PREVIEW_COUNT,
  HOME_RECENT_PREVIEW_COUNT,
  homePendingListInput,
  isHomeDigestEmpty,
  resolveHomeIntroCard,
  selectPendingChangeRequests,
} from "../helpers/home";
import type { KnownNode, KnownNodeCache } from "../helpers/known-node-cache";
import { useHrefWithCurrentSearch } from "../helpers/link-search";
import { NodeAvatar } from "../helpers/node-icons";
import {
  homeGettingStartedDismissKey,
  homeWelcomeDismissKey,
  useHomeDismissal,
} from "../hooks/use-home-dismissal";
import { useKeepFocus } from "../hooks/use-keep-focus";
import { ActivityRow } from "./activity";
import { HomeGuideContext, type HomeGuideMode } from "./home-guide-context";
import { HomeSection, HomeSectionLink } from "./home-section";
import { InboxListSkeleton } from "./skeletons";

/** Button-flavored sibling of `HomeSectionLink` for "view all" actions that
 * open UI state rather than navigate — e.g. the Recent section's escape
 * hatch is the Search dialog's own Recent tab, not a route. */
function HomeSectionButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 font-medium text-muted-foreground text-xs transition-colors hover:bg-accent/40 hover:text-foreground"
      onClick={onClick}
      type="button"
    >
      {label}
      <ChevronRight aria-hidden="true" size={13} />
    </button>
  );
}

function HomeSectionHint({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-border/50 border-dashed px-3 py-3 text-muted-foreground text-xs">
      {children}
    </p>
  );
}

function PendingReviewRow({ changeRequest }: { changeRequest: ChangeRequestVO }) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const href = useHrefWithCurrentSearch(`/inbox/${changeRequest.id}`);

  return (
    <Link
      className="group flex min-w-0 items-center gap-2.5 px-3 py-2.5 transition-colors hover:bg-accent/25"
      href={href}
    >
      <span
        aria-hidden="true"
        className={`size-2 shrink-0 rounded-full border ${statusTone(changeRequest.status)}`}
      />
      <span className="min-w-0 flex-1 truncate font-medium text-sm">
        {getChangeRequestTitle(changeRequest, messages)}
      </span>
      <span className="hidden min-w-0 max-w-[12rem] shrink-0 truncate text-muted-foreground text-xs sm:block">
        {getChangeRequestScopeName(changeRequest, messages)}
      </span>
      <span className="shrink-0 font-mono text-[11px] text-muted-foreground transition-colors group-hover:text-foreground">
        {formatListTime(changeRequest.updatedAt, locale)}
      </span>
    </Link>
  );
}

/** What Home shows on a server that is older than "waiting for you". */
function PendingReviews({ orpc }: { orpc: BusabaseQueryUtils }) {
  const { home } = useCoreI18n();
  const listQuery = useQuery(
    orpc.changeRequests.list.queryOptions({ input: homePendingListInput() }),
  );
  const changeRequests = selectPendingChangeRequests(listQuery.data?.changeRequests ?? []);
  // The whole-space total: the preview list is only the first few, so it can
  // never be the number.
  const countsQuery = useQuery(orpc.changeRequests.reviewCount.queryOptions({}));
  if (changeRequests.length === 0) return null;
  return (
    <HomeSection
      action={<HomeSectionLink href={changeListHref("review")} label={home.pendingViewAll} />}
      count={fmt(home.pendingCount, { count: countsQuery.data?.review ?? changeRequests.length })}
      name="pending"
      title={home.pendingTitle}
    >
      <div className="overflow-hidden rounded-lg border border-review/35 bg-review/5 divide-y divide-border/50">
        {changeRequests.slice(0, HOME_PENDING_PREVIEW_COUNT).map((changeRequest) => (
          <PendingReviewRow changeRequest={changeRequest} key={changeRequest.id} />
        ))}
      </div>
    </HomeSection>
  );
}

function RecentNodeCard({ node }: { node: KnownNode }) {
  const href = useHrefWithCurrentSearch(node.path);

  return (
    <Link
      className="group flex min-w-0 items-center gap-2.5 rounded-lg border border-border/60 bg-card px-3 py-2.5 transition-colors hover:border-border hover:bg-accent/25"
      href={href}
    >
      {/* Same avatar resolution the Search dialog's rows use — a custom icon
          set on this node must look the same here as it does everywhere else
          it's shown, not silently fall back to the generic type glyph. */}
      <span
        aria-hidden="true"
        className="flex size-4 shrink-0 items-center justify-center overflow-hidden text-muted-foreground transition-colors group-hover:text-foreground"
      >
        <NodeAvatar node={node} />
      </span>
      <span className="min-w-0 flex-1 truncate font-medium text-sm">{node.name}</span>
    </Link>
  );
}

/** "Welcome page" / "Getting started" — brings back a top card this member closed. */
function HomeReopenButton({
  icon,
  label,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <div className="-mb-3 flex justify-end">
      <button
        className="inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-card px-2 py-1 font-medium text-muted-foreground text-xs transition-colors hover:bg-accent/40 hover:text-foreground"
        data-home-reopen=""
        onClick={onClick}
        type="button"
      >
        {icon}
        {label}
      </button>
    </div>
  );
}

/**
 * The workbench landing page. Answers "where do I pick up?" with three stacked
 * signals — what needs you, what you were last in, what the workspace has been
 * doing — instead of dropping every visitor straight into Inbox, whose empty
 * state reads as "nothing here for you" to anyone without a pending review.
 *
 * Above those, one optional top card (`resolveHomeIntroCard`): the space's
 * welcome page — a Doc/HTML node a manager chose, read through the node's own
 * ACL — or, without one, the built-in Getting started for an empty space or a
 * member who has not opened anything yet. Each member can close it; a small
 * button brings it back.
 *
 * Deliberately read-only: reviewing, browsing and auditing all still happen on
 * their own pages, which each section links out to.
 */
export function HomeView({
  emptyGuide,
  nodeCache,
  onOpenSearch,
  orpc,
}: {
  /** Onboarding guide shown when the workspace has nothing to show at all. */
  emptyGuide?: ReactNode;
  /** Scoped known-node cache; its `visited` list IS the recently-visited feed. */
  nodeCache: KnownNodeCache;
  /** Opens the Search dialog (defaults to its Recent tab) — used by the
   * "Recently visited" section's "view all" action, since that list has no
   * dedicated route of its own. */
  onOpenSearch: () => void;
  orpc: BusabaseQueryUtils;
}) {
  const messages = useCoreI18n();
  const home = messages.home;

  // Same store the search dialog reads — visiting a node anywhere in the app
  // already records it, so this feed needs no tracking of its own.
  const nodeCacheSnapshot = useSyncExternalStore(
    nodeCache.subscribe,
    nodeCache.getSnapshot,
    nodeCache.getSnapshot,
  );
  const recentNodes = nodeCacheSnapshot.visited.slice(0, HOME_RECENT_PREVIEW_COUNT);
  const recentAppNodes = useMemo(
    () =>
      nodeCacheSnapshot.visited
        .filter((node) => node.type === "airapp")
        .slice(0, HOME_RECENT_APPS_PREVIEW_COUNT),
    [nodeCacheSnapshot.visited],
  );

  const waiting = useWaiting(orpc);
  const nextDays = useNextDays(orpc);
  const standsBack = useStandBack(nextDays.isReading);
  const keepFocus = useKeepFocus<HTMLDivElement>();

  const activityQuery = useQuery(
    orpc.activity.listPaged.queryOptions({
      input: { limit: HOME_ACTIVITY_PREVIEW_COUNT * MOST_REPEATS },
    }),
  );
  const activityEvents = useMemo(
    () =>
      withoutRepeats(activityQuery.data?.items ?? [])
        .map((item) => buildActivityEventFromItem(item, messages))
        .filter((event): event is ActivityEvent => event !== null)
        .slice(0, HOME_ACTIVITY_PREVIEW_COUNT),
    [activityQuery.data, messages],
  );

  // A brand-new workspace gets the onboarding guide rather than three empty shells.
  const isEverythingEmpty = isHomeDigestEmpty({
    activityCount: activityEvents.length,
    isActivityLoaded: !activityQuery.isPending,
    // Not while it could not be read: an empty space is a claim, too.
    isWaitingLoaded: waiting.data !== undefined,
    pendingCount: waiting.data?.needsYou.count ?? 0,
    recentCount: recentNodes.length,
  });

  const welcome = useSpaceWelcome(orpc);
  const introCard = resolveHomeIntroCard({
    welcome: welcome.state,
    isDigestLoaded: !activityQuery.isPending && !waiting.isPending,
    isDigestEmpty: isEverythingEmpty,
    recentCount: recentNodes.length,
  });
  const [welcomeDismissed, setWelcomeDismissed] = useHomeDismissal(
    welcome.state === "readable" ? homeWelcomeDismissKey(nodeCache.scope, welcome.nodeId) : null,
  );
  const [guideDismissed, setGuideDismissed] = useHomeDismissal(
    homeGettingStartedDismissKey(nodeCache.scope),
  );
  // Getting started is the host's own guide element (it owns the edition,
  // language, create modal and agent cue); a host without one gets no card.
  const guideAudience: HomeGuideMode["audience"] | null = !emptyGuide
    ? null
    : introCard === "gettingStartedNewSpace"
      ? "newSpace"
      : introCard === "gettingStartedMember"
        ? "member"
        : null;
  const guideMode = useMemo<HomeGuideMode | null>(
    () =>
      guideAudience
        ? {
            audience: guideAudience,
            onDismiss: () => setGuideDismissed(true),
            // `member` means the space already has content (the digest is not
            // empty), so the guide is secondary there: one expandable row.
            startCollapsed: guideAudience === "member",
          }
        : null,
    [guideAudience, setGuideDismissed],
  );
  const showWelcome = welcome.state === "readable" && introCard === "welcome" && !welcomeDismissed;
  const showGuide = guideMode !== null && !guideDismissed;
  // In an empty space the guide stands in for the empty section shells, as it
  // always has; everywhere else the sections stay, unchanged, below the card.
  const showSections = !(showGuide && guideAudience === "newSpace");

  return (
    <section className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
      <div
        className="min-h-0 flex-1 overflow-auto px-4 py-4 outline-none sm:px-5"
        data-dashboard-scroll="home"
        ref={keepFocus}
        tabIndex={-1}
      >
        <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-6">
          {introCard === "welcome" && welcomeDismissed ? (
            <HomeReopenButton
              icon={<BookOpen aria-hidden="true" size={13} />}
              label={messages.spaceWelcome.reopen}
              onClick={() => setWelcomeDismissed(false)}
            />
          ) : guideMode && guideDismissed ? (
            <HomeReopenButton
              icon={<Sparkles aria-hidden="true" size={13} />}
              label={messages.gettingStarted.reopen}
              onClick={() => setGuideDismissed(false)}
            />
          ) : null}
          {showWelcome ? (
            <SpaceWelcomeCard detail={welcome.detail} onClose={() => setWelcomeDismissed(true)} />
          ) : null}
          {showGuide ? (
            <HomeGuideContext.Provider value={guideMode}>{emptyGuide}</HomeGuideContext.Provider>
          ) : null}
          {showSections ? (
            <>
              <HomeWeek days={nextDays} orpc={orpc} />

              {/* An empty "Waiting for you" card is exactly the cold greeting this
                landing page exists to avoid: then it is one quiet line. Not before
                the days above it, which would push it from under the reader's hand. */}
              {standsBack ? null : (
                <HomeWaiting
                  days={nextDays}
                  orpc={orpc}
                  otherwise={<PendingReviews orpc={orpc} />}
                />
              )}

              <HomeSection
                action={
                  recentNodes.length > 0 ? (
                    <HomeSectionButton label={home.recentViewAll} onClick={onOpenSearch} />
                  ) : undefined
                }
                name="recent"
                title={home.recentTitle}
              >
                {recentNodes.length > 0 ? (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {recentNodes.map((node) => (
                      <RecentNodeCard key={node.id} node={node} />
                    ))}
                  </div>
                ) : (
                  <HomeSectionHint>{home.recentEmptyBody}</HomeSectionHint>
                )}
              </HomeSection>

              {recentAppNodes.length > 0 ? (
                <HomeSection
                  action={<HomeSectionLink href="/apps" label={home.recentAppsViewAll} />}
                  name="recentApps"
                  title={home.recentAppsTitle}
                >
                  <AppLauncherGrid nodes={recentAppNodes} />
                </HomeSection>
              ) : null}

              <HomeSection
                action={<HomeSectionLink href="/activity" label={home.activityViewAll} />}
                name="activity"
                title={home.activityTitle}
              >
                {activityQuery.isPending ? (
                  <InboxListSkeleton />
                ) : activityEvents.length > 0 ? (
                  <div>
                    {activityEvents.map((event) => (
                      <ActivityRow event={event} key={event.id} />
                    ))}
                  </div>
                ) : (
                  <HomeSectionHint>{home.activityEmptyBody}</HomeSectionHint>
                )}
              </HomeSection>
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
