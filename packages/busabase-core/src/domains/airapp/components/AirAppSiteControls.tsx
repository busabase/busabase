"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type {
  AirAppSiteActionVO,
  AirAppSiteBlocker,
  AirAppSitePublication,
  AirAppSiteStateVO,
} from "busabase-contract/domains/airapp/contract";
import { Button } from "kui/button";
import { DropdownMenuItem } from "kui/dropdown-menu";
import { Label } from "kui/label";
import { Switch } from "kui/switch";
import { ExternalLink, Globe, Loader2, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { fmt, useCoreI18n } from "../../../i18n";
import { useHasSitePublishAccess } from "../hooks/use-site-publish-access";
import type { AirAppRunStatus } from "../store/airapp-runner-store";
import {
  readSiteAccessDenial,
  type SiteAccessDenial,
  siteAccessMessage,
  siteDeploymentDenial,
} from "../utils/site-access";
import { AirAppSiteAddress } from "./AirAppSiteAddress";
import { AirAppSiteDomains } from "./AirAppSiteDomains";
import { AirAppSiteEnvironment } from "./AirAppSiteEnvironment";
import { useAirAppEnginePlanGate } from "./engine-availability-context";

type CoreMessages = ReturnType<typeof useCoreI18n>;

const formatBytes = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** One blocker in the viewer's locale. Exhaustive, so a new code cannot ship unworded. */
export const airAppSiteBlockerMessage = (
  messages: CoreMessages,
  blocker: AirAppSiteBlocker,
): string => {
  const copy = messages.airapp.site.blockers;
  switch (blocker.code) {
    case "not-a-site-app":
    case "python-runtime":
      return copy[blocker.code];
    case "invalid-manifest":
      return fmt(copy[blocker.code], { detail: blocker.detail });
    case "unsafe-path":
    case "entry-missing":
    case "entry-not-javascript":
    case "entry-no-default-export":
    case "no-index-page":
      return fmt(copy[blocker.code], { path: blocker.path });
    case "entry-syntax-error":
      return fmt(copy[blocker.code], { path: blocker.path, detail: blocker.detail });
    case "unsupported-import":
      return fmt(copy[blocker.code], { path: blocker.path, specifier: blocker.specifier });
    case "asset-too-large":
      return fmt(copy[blocker.code], { path: blocker.path, size: formatBytes(blocker.size) });
    case "too-many-assets":
      return fmt(copy[blocker.code], { count: String(blocker.count) });
    default: {
      const exhaustive: never = blocker;
      throw new Error(`Unknown site blocker: ${JSON.stringify(exhaustive)}`);
    }
  }
};

/** What is stopping the app, in place of a preview that does not exist. */
export function AirAppSiteBlockers({ blockers }: { blockers: readonly AirAppSiteBlocker[] }) {
  const messages = useCoreI18n();
  return (
    <div
      aria-live="polite"
      className="notranslate grid h-full min-h-[160px] place-items-center p-6"
      data-airapp-site-blockers=""
      role="status"
      translate="no"
    >
      <div className="flex max-w-md flex-col gap-3">
        <p className="flex items-center gap-2 font-medium text-foreground text-sm">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-destructive" />
          {messages.airapp.site.blockedTitle}
        </p>
        <ul className="list-disc space-y-1 pl-6 text-muted-foreground text-xs">
          {blockers.map((blocker) => (
            <li data-airapp-site-blocker={blocker.code} key={JSON.stringify(blocker)}>
              {airAppSiteBlockerMessage(messages, blocker)}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const useSiteState = (orpc: BusabaseQueryUtils, nodeId: string, enabled = true) =>
  useQuery({ ...orpc.airapps.siteState.queryOptions({ input: { nodeId } }), enabled });

const publicationLabel = (messages: CoreMessages, publication: AirAppSitePublication): string =>
  ({
    "not-live": messages.airapp.site.statusNotLive,
    live: messages.airapp.site.statusLive,
    "live-with-changes": messages.airapp.site.statusLiveWithChanges,
  })[publication];

/** Whether Go live has something to do right now. */
export const canGoLive = (state: AirAppSiteStateVO): boolean =>
  state.engine === "available" &&
  !state.publicationLock &&
  !state.environmentDeploymentLock &&
  state.previewVersion !== null &&
  !state.previewStale &&
  (state.previewVersion !== state.liveVersion ||
    !state.isPublic ||
    Boolean(state.liveEnvironmentStale));

/** The reason Go live is unavailable, when the person has something to do about it. */
export const goLiveNote = (messages: CoreMessages, state: AirAppSiteStateVO): string | null => {
  if (state.engine !== "available" || state.blockers.length > 0) return null;
  if (state.publicationLock) {
    return fmt(messages.airapp.site.publish.planRequired, {
      plan: state.publicationLock.planLabel,
    });
  }
  if (siteDeploymentDenial(state)) return messages.airapp.site.environment.manageRequired;
  if (state.previewVersion === null) return messages.airapp.site.noPreview;
  if (state.previewStale) return messages.airapp.site.previewStale;
  return state.liveEnvironmentStale ? messages.airapp.site.environment.latestOnPublish : null;
};

const siteErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The Go live button and the site's state, beside Run. */
export function AirAppSiteGoLive({
  orpc,
  nodeId,
  runStatus,
  filesRevision,
  renderMenuAction,
}: {
  orpc: BusabaseQueryUtils;
  nodeId: string;
  runStatus: AirAppRunStatus;
  /** Changes when the app's files do, which is what makes a preview stale. */
  filesRevision: string;
  renderMenuAction?: (action: ReactNode, state?: AirAppSiteStateVO) => ReactNode;
}) {
  const messages = useCoreI18n();
  const planGate = useAirAppEnginePlanGate();
  const hasPublishAccess = useHasSitePublishAccess();
  const client = useQueryClient();
  const [accessDenied, setAccessDenied] = useState<SiteAccessDenial | null>(null);
  const { data: state, refetch } = useQuery({
    ...orpc.airapps.siteState.queryOptions({ input: { nodeId } }),
    staleTime: 0,
    refetchOnMount: "always",
  });
  const lastChecked = useRef({ filesRevision, runStatus });
  const domains = useQuery({
    ...orpc.airapps.siteDomains.queryOptions({ input: { nodeId } }),
    enabled: !renderMenuAction && Boolean(state?.address && state.engine !== "not-offered"),
  });

  // A finished deploy or an edited file changes the answer; the query cannot see either.
  useEffect(() => {
    const previous = lastChecked.current;
    lastChecked.current = { filesRevision, runStatus };
    if (
      previous.filesRevision !== filesRevision ||
      (previous.runStatus !== runStatus && (runStatus === "ready" || runStatus === "error"))
    )
      void refetch();
  }, [runStatus, filesRevision, refetch]);

  const goLive = useMutation({
    mutationFn: () => orpc.airapps.siteGoLive.call({ nodeId }),
    onSuccess: async ({ outcome, state: next }: AirAppSiteActionVO) => {
      await refetch();
      if (outcome === "ok") {
        await client.invalidateQueries({
          queryKey: orpc.airapps.siteReleases.queryOptions({ input: { nodeId } }).queryKey,
        });
        toast.success(messages.airapp.site.goLiveDone);
      }
      if (outcome === "preview-stale") toast.error(messages.airapp.site.previewStale);
      if (outcome === "no-preview") toast.error(messages.airapp.site.noPreview);
      if (outcome === "blocked") {
        const first = next.blockers[0];
        toast.error(first ? airAppSiteBlockerMessage(messages, first) : messages.airapp.runFailed);
      }
    },
    onError: (error) => {
      const denial = readSiteAccessDenial(error);
      setAccessDenied(denial);
      toast.error(
        denial
          ? siteAccessMessage(messages.airapp.site.environment, denial)
          : siteErrorMessage(error),
      );
    },
  });

  if (!state || state.engine === "not-offered") return renderMenuAction?.(null) ?? null;
  if (renderMenuAction)
    return renderMenuAction(
      <DropdownMenuItem
        data-airapp-site-go-live=""
        disabled={
          Boolean(accessDenied) ||
          !hasPublishAccess ||
          !canGoLive(state) ||
          goLive.isPending ||
          runStatus === "starting"
        }
        onSelect={() => goLive.mutate()}
      >
        {goLive.isPending ? <Loader2 className="animate-spin" /> : <Globe />}
        {state.liveVersion ? messages.airapp.site.publishUpdate : messages.airapp.site.goLive}
      </DropdownMenuItem>,
      state,
    );
  const note = accessDenied
    ? siteAccessMessage(messages.airapp.site.environment, accessDenied)
    : !hasPublishAccess &&
        !state.publicationLock &&
        state.engine === "available" &&
        state.blockers.length === 0
      ? messages.airapp.site.publish.ownerOrAdminRequired
      : goLiveNote(messages, state);
  const address =
    (!domains.isError &&
      domains.data?.bindings.find((binding) => binding.status === "active")?.url) ||
    state.address;

  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-1.5"
      data-airapp-site-publication={state.publication}
    >
      {note ? (
        <span
          className="hidden max-w-64 truncate text-muted-foreground text-xs lg:inline"
          data-airapp-site-note=""
          title={note}
        >
          {note}
        </span>
      ) : null}
      <span className="shrink-0 whitespace-nowrap text-muted-foreground text-xs">
        {publicationLabel(messages, state.publication)}
      </span>
      {state.publication !== "not-live" && address ? (
        <Button aria-label={address} asChild size="icon-sm" title={address} variant="outline">
          <a data-airapp-site-open="" href={address} rel="noreferrer" target="_blank">
            <ExternalLink className="size-3.5" />
          </a>
        </Button>
      ) : null}
      <Button
        data-airapp-site-go-live=""
        disabled={
          Boolean(accessDenied) ||
          (state.publicationLock ? !planGate?.onUpgrade : !hasPublishAccess || !canGoLive(state)) ||
          goLive.isPending ||
          runStatus === "starting"
        }
        onClick={() => (state.publicationLock ? planGate?.onUpgrade?.() : goLive.mutate())}
        size="sm"
        type="button"
      >
        {goLive.isPending ? (
          <Loader2 className="size-3.5 animate-spin" />
        ) : (
          <Globe className="size-3.5" />
        )}
        {state.publicationLock
          ? fmt(messages.airapp.enginePlan.upgrade, {
              plan: planGate?.planLabel ?? state.publicationLock.planLabel,
            })
          : state.liveVersion
            ? messages.airapp.site.publishUpdate
            : messages.airapp.site.goLive}
      </Button>
    </div>
  );
}

/**
 * Whether the settings dialog has a site worth showing.
 *
 * On a plan that leaves the Website out, an address that has never been live
 * never can be: showing it beside "Public · go live first" read as a site that
 * was one click away, while the app was in fact running in the browser. It is
 * still shown once a version has been live — a space that downgraded keeps the
 * switch that takes its site down.
 */
export const showsAirAppSiteSettings = (state: AirAppSiteStateVO): boolean =>
  Boolean(state.address) &&
  !((state.engine === "locked" || state.publicationLock) && state.liveVersion === null);

/** Environment bindings share the site's state, independently of release settings. */
export function AirAppSiteEnvironmentSettings({
  orpc,
  nodeId,
  enabled = true,
}: {
  orpc: BusabaseQueryUtils;
  nodeId: string;
  enabled?: boolean;
}) {
  const messages = useCoreI18n();
  const copy = messages.airapp.site.environment;
  const site = useSiteState(orpc, nodeId, enabled);
  if (site.isError && !site.data) {
    const denial = readSiteAccessDenial(site.error);
    return (
      <div className="space-y-3" role="alert">
        <p className="text-destructive text-sm">
          {denial ? siteAccessMessage(copy, denial) : copy.loadFailed}
        </p>
        {!denial ? (
          <Button onClick={() => void site.refetch()} size="sm" type="button" variant="outline">
            {copy.retry}
          </Button>
        ) : null}
      </div>
    );
  }
  if (!site.data) return <p role="status">{copy.loading}</p>;
  if (!site.data.address)
    return (
      <p className="text-muted-foreground text-sm" role="status">
        {messages.airapp.requiredEngineUnavailable.site}
      </p>
    );
  return <AirAppSiteEnvironment enabled={enabled} nodeId={nodeId} orpc={orpc} state={site.data} />;
}

/** The site's address and public switch, in the AirApp's settings. */
export function AirAppSiteSettings({
  orpc,
  nodeId,
  enabled = true,
}: {
  orpc: BusabaseQueryUtils;
  nodeId: string;
  enabled?: boolean;
}) {
  const messages = useCoreI18n();
  const copy = messages.airapp.site;
  const publicSwitchId = useId();
  const hasPublishAccess = useHasSitePublishAccess();
  const [accessDenied, setAccessDenied] = useState<SiteAccessDenial | null>(null);
  const { data: state, refetch } = useSiteState(orpc, nodeId, enabled);

  const setPublic = useMutation({
    mutationFn: (next: boolean) =>
      next
        ? orpc.airapps.siteRepublish.call({ nodeId })
        : orpc.airapps.siteUnpublish.call({ nodeId }),
    onSuccess: () => refetch(),
    onError: (error) => {
      const denial = readSiteAccessDenial(error);
      setAccessDenied(denial);
      toast.error(denial ? siteAccessMessage(copy.environment, denial) : siteErrorMessage(error));
    },
  });

  if (!state?.address) return null;
  if (!showsAirAppSiteSettings(state)) return null;
  const hasLiveVersion = state.liveVersion !== null;
  // A locked plan, or a member without manage, may take a site down but not put one back up.
  const switchDisabled =
    !hasLiveVersion ||
    setPublic.isPending ||
    (!state.isPublic &&
      (Boolean(accessDenied) || Boolean(state.environmentDeploymentLock) || !hasPublishAccess)) ||
    ((state.engine !== "available" || Boolean(state.publicationLock)) && !state.isPublic);
  // Only when the switch could otherwise come on: the Vault and plan locks explain themselves.
  const showsPublishNote =
    !hasPublishAccess &&
    hasLiveVersion &&
    !state.isPublic &&
    !accessDenied &&
    !state.environmentDeploymentLock &&
    state.engine === "available" &&
    !state.publicationLock;

  return (
    // `relative` holds the screen-reader-only labels below. Without it they stretch the dialog this
    // sits in, and bringing the short address into view scrolls the dialog's own title away.
    <div
      className="relative space-y-3 rounded-md border border-border px-3 py-2"
      data-airapp-site-settings=""
    >
      <div className="space-y-1">
        <p className="font-medium text-foreground text-sm">{copy.addressLabel}</p>
        {state.publication === "not-live" ? (
          <p className="break-all text-muted-foreground text-xs" data-airapp-site-address="">
            {state.address}
          </p>
        ) : (
          <a
            className="break-all text-primary text-xs underline-offset-2 hover:underline"
            data-airapp-site-address=""
            href={state.address}
            rel="noreferrer"
            target="_blank"
          >
            {state.address}
          </a>
        )}
      </div>
      <AirAppSiteAddress enabled={enabled} nodeId={nodeId} orpc={orpc} state={state} />
      {accessDenied || state.environmentDeploymentLock ? (
        <p className="text-muted-foreground text-xs" data-airapp-site-access-denied="" role="alert">
          {siteAccessMessage(copy.environment, accessDenied ?? "space-vault-manage")}
        </p>
      ) : null}
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <Label htmlFor={publicSwitchId}>{copy.publicLabel}</Label>
          <p className="text-muted-foreground text-xs">
            {!hasLiveVersion
              ? copy.publicNotYet
              : state.isPublic
                ? copy.publicOnHint
                : copy.publicOffHint}
          </p>
          {showsPublishNote ? (
            <p
              className="text-muted-foreground text-xs"
              data-airapp-site-publish-manage-required=""
            >
              {copy.publish.ownerOrAdminRequired}
            </p>
          ) : null}
        </div>
        <Switch
          checked={state.isPublic}
          data-airapp-site-public=""
          disabled={switchDisabled}
          id={publicSwitchId}
          onCheckedChange={(next) => setPublic.mutate(next)}
        />
      </div>
      <AirAppSiteDomains enabled={enabled} nodeId={nodeId} orpc={orpc} state={state} />
    </div>
  );
}
