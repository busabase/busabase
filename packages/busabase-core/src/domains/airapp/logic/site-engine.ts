import "server-only";

import { ORPCError } from "@orpc/server";
import type { AuditAction } from "busabase-contract/contract/audit-actions";
import type {
  AirAppSiteActionVO,
  AirAppSiteAddressCheckVO,
  AirAppSiteAddressVO,
  AirAppSiteDirectValueInput,
  AirAppSiteDomainsVO,
  AirAppSiteEnvironmentBinding,
  AirAppSiteEnvironmentVO,
  AirAppSiteLogsVO,
  AirAppSitePublication,
  AirAppSiteReleasesVO,
  AirAppSiteStateVO,
} from "busabase-contract/domains/airapp/contract";
import { and, eq } from "drizzle-orm";
import {
  getContextAirAppSiteHost,
  getContextSpaceId,
  resolveContextAirAppEngineLock,
} from "../../../context";
import { getDb } from "../../../db";
import { busabaseNodes } from "../../../db/schema";
import { noteAuditEvent } from "../../../logic/audit-writer";
import { assertNodePermission, assertWorkspacePermission } from "../../../logic/node-acl";
import { getFileTreeKind, listFileTreeFiles, readFileTreeFileBytes } from "../../filetree/handlers";
import { AIRAPP_MANIFEST_PATH } from "../utils/airapp-runtime-descriptor";
import {
  ASSETS_ONLY_WORKER,
  computeSiteVersion,
  resolveSiteBundle,
  SITE_MAX_ASSET_BYTES,
  type SiteBundle,
  type SiteBundleBlocker,
  type SiteBundleInputFile,
  selectSiteSourcePaths,
} from "../utils/site-bundle";
import type { AirAppSiteHost, AirAppSiteRecord } from "../utils/site-host";
import { assertEngineIncludedInPlan } from "./engine-availability";
import { currentPreviewOwner, registerLocalPreview } from "./local-preview-registry";

/**
 * The `site` engine, seen from the app's side: a deployment, not a session.
 *
 * What makes it different from a run is that the server reads the files itself.
 * A run mounts what the browser sends; a site publishes to the public, so
 * nothing about what goes out is taken from the client. It also has no process to
 * keep alive, so running it twice with the same files is the same as once, which
 * is what lets opening the node "run" it without uploading anything new.
 */

const READ_CONCURRENCY = 16;

const previewUrlFor = (nodeId: string): string =>
  `/api/airapp-preview/${encodeURIComponent(nodeId)}/`;

const listAllFiles = async (nodeId: string) => {
  const config = getFileTreeKind("airapp");
  const files: Awaited<ReturnType<typeof listFileTreeFiles>> = [];
  let after: string | undefined;
  for (;;) {
    const page = await listFileTreeFiles(config, nodeId, { limit: 5_000, after });
    files.push(...page);
    if (page.length < 5_000) return files;
    after = page.at(-1)?.path;
  }
};

/** Reads only what could deploy, and never a file too large to deploy anyway. */
const loadSiteFiles = async (nodeId: string): Promise<SiteBundleInputFile[]> => {
  const config = getFileTreeKind("airapp");
  const listing = await listAllFiles(nodeId);
  if (!listing.some((file) => file.path === AIRAPP_MANIFEST_PATH)) return [];

  const manifest = (await readFileTreeFileBytes(config, nodeId, AIRAPP_MANIFEST_PATH)).toString(
    "utf8",
  );
  const selected = new Set(
    selectSiteSourcePaths(
      manifest,
      listing.map((file) => file.path),
    ),
  );
  const wanted = listing.filter(
    (file) => selected.has(file.path) && file.path !== AIRAPP_MANIFEST_PATH,
  );

  const files: SiteBundleInputFile[] = [{ path: AIRAPP_MANIFEST_PATH, content: manifest }];
  for (let start = 0; start < wanted.length; start += READ_CONCURRENCY) {
    files.push(
      ...(await Promise.all(
        wanted.slice(start, start + READ_CONCURRENCY).map(async (file) =>
          file.size > SITE_MAX_ASSET_BYTES
            ? { path: file.path, content: new Uint8Array(0), knownSize: file.size }
            : {
                path: file.path,
                content: new Uint8Array(await readFileTreeFileBytes(config, nodeId, file.path)),
              },
        ),
      )),
    );
  }
  return files;
};

type LoadedSite =
  | { blockers: SiteBundleBlocker[]; bundle: null; version: null }
  | { blockers: []; bundle: SiteBundle; version: string };

const loadSite = async (nodeId: string): Promise<LoadedSite> => {
  const result = await resolveSiteBundle(await loadSiteFiles(nodeId));
  if (!result.ok) return { blockers: result.blockers, bundle: null, version: null };
  return { blockers: [], bundle: result.bundle, version: await computeSiteVersion(result.bundle) };
};

/** What the owner of a site's key sees it called. Only asked when uploading. */
const readAppName = async (nodeId: string): Promise<string> => {
  const db = await getDb();
  const [node] = await db
    .select({ name: busabaseNodes.name })
    .from(busabaseNodes)
    .where(and(eq(busabaseNodes.spaceId, getContextSpaceId()), eq(busabaseNodes.id, nodeId)))
    .limit(1);
  return node?.name?.trim() || nodeId;
};

const isLive = (record: AirAppSiteRecord): boolean =>
  record.isPublic && record.liveVersion !== null;

const publicationOf = (record: AirAppSiteRecord, version: string | null): AirAppSitePublication => {
  if (!isLive(record)) return "not-live";
  return record.liveVersion === version && !environmentStale(record, "live")
    ? "live"
    : "live-with-changes";
};

const environmentStale = (record: AirAppSiteRecord, kind: "preview" | "live"): boolean =>
  record[`${kind}Version`] !== null &&
  (record[`${kind}EnvironmentRevision`] ?? null) !== (record.environmentRevision ?? null);

const assertEnvironmentDeploymentAccess = (record: AirAppSiteRecord): void => {
  if (record.environmentDeploymentLock)
    throw new ORPCError("FORBIDDEN", {
      message:
        "Deploying a website with Space Vault bindings requires a Space owner or admin and a manage-level credential.",
      data: record.environmentDeploymentLock,
    });
};

type SiteAccess = Pick<AirAppSiteStateVO, "engine" | "publicationLock">;

const toState = (
  nodeId: string,
  access: SiteAccess,
  record: AirAppSiteRecord,
  loaded: LoadedSite,
): AirAppSiteStateVO => ({
  ...access,
  environmentDeploymentLock: record.environmentDeploymentLock ?? null,
  address: record.address,
  publication: publicationOf(record, loaded.version),
  isPublic: isLive(record),
  previewUrl: record.previewVersion ? previewUrlFor(nodeId) : null,
  previewShareUrl: record.previewShareUrl ?? null,
  previewVersion: record.previewVersion,
  liveVersion: record.liveVersion,
  currentVersion: loaded.version,
  previewStale: record.previewVersion !== null && record.previewVersion !== loaded.version,
  previewEnvironmentStale: environmentStale(record, "preview"),
  liveEnvironmentStale: environmentStale(record, "live"),
  previewDeployedAt: record.previewDeployedAt?.toISOString() ?? null,
  liveDeployedAt: record.liveDeployedAt?.toISOString() ?? null,
  blockers: loaded.blockers,
});

const NOT_OFFERED: AirAppSiteStateVO = {
  engine: "not-offered",
  address: null,
  publication: "not-live",
  isPublic: false,
  previewUrl: null,
  previewShareUrl: null,
  previewVersion: null,
  liveVersion: null,
  currentVersion: null,
  previewStale: false,
  previewEnvironmentStale: false,
  liveEnvironmentStale: false,
  previewDeployedAt: null,
  liveDeployedAt: null,
  blockers: [],
};

const resolveSiteAccess = async (host: AirAppSiteHost): Promise<SiteAccess> => {
  if (!host.isConfigured()) return { engine: "not-configured", publicationLock: null };
  const lock = await resolveContextAirAppEngineLock();
  return {
    engine: lock?.lockedEngines.includes("site") ? "locked" : "available",
    publicationLock: lock?.sitePublishingLocked ? { planLabel: lock.planLabel } : null,
  };
};

/** Refuses what this deployment cannot do at all. Comes before any plan question. */
const requireConfiguredHost = (): AirAppSiteHost => {
  const host = getContextAirAppSiteHost();
  if (!host) {
    throw new ORPCError("FORBIDDEN", {
      message: 'AirApp engine "site" is not offered by this deployment.',
    });
  }
  if (!host.isConfigured()) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: 'AirApp engine "site" is not configured on this deployment.',
    });
  }
  return host;
};

const requireUsableHost = async (publishing = false) => {
  const host = requireConfiguredHost();
  await assertEngineIncludedInPlan("site");
  const access = await resolveSiteAccess(host);
  if (publishing && access.publicationLock) {
    const upgradeUrl = (await resolveContextAirAppEngineLock())?.upgradeUrl;
    throw new ORPCError("FORBIDDEN", {
      message: `Website previews are included in this space's plan. Upgrade to ${access.publicationLock.planLabel} to publish a public website${upgradeUrl ? `: ${upgradeUrl}` : "."}`,
      data: {
        reason: "AIRAPP_SITE_PUBLISH_PLAN_REQUIRED",
        planLabel: access.publicationLock.planLabel,
        ...(upgradeUrl ? { upgradeUrl } : {}),
      },
    });
  }
  return { host, access };
};

/** Not a refusal when locked: a lapsed plan still has to see the site it may need to take down. */
export const getSiteState = async (nodeId: string): Promise<AirAppSiteStateVO> => {
  await assertNodePermission(nodeId, "write");
  const host = getContextAirAppSiteHost();
  if (!host) return NOT_OFFERED;
  const access = await resolveSiteAccess(host);
  return toState(nodeId, access, await host.readSite(nodeId), await loadSite(nodeId));
};

/** The website lives with the host, so its events are written once the host has done it. */
const noteSite = (
  action: Extract<AuditAction, `site.${string}`>,
  nodeId: string,
  metadata: Record<string, unknown> = {},
): Promise<void> => noteAuditEvent({ action, nodeId, metadata });

/**
 * How the website stood before an action, read only to tell a change from a
 * repeat of what is already so. Null when it cannot be read: the action goes
 * ahead and is recorded, because a missing entry is worse than a repeated one.
 */
const readBefore = async <T>(read: () => Promise<T> | undefined): Promise<T | null> => {
  try {
    return (await read()) ?? null;
  } catch (error) {
    console.error("[busabase] Could not read the website before changing it", error);
    return null;
  }
};

/** Which variables are set and where each one comes from; never a value. */
const environmentEntries = (environment: AirAppSiteEnvironmentVO): string[] =>
  [...environment.bindings, ...(environment.directValues ?? [])]
    .map((entry) => `${entry.envName}=${entry.vaultItemId}`)
    .sort();

const NO_ENVIRONMENT: AirAppSiteEnvironmentVO = { available: false, sources: [], bindings: [] };

/** Check after ACLs so Site settings cannot create host state for another node type. */
const requireAirAppEnvironmentNode = async (nodeId: string): Promise<void> => {
  const db = await getDb();
  const [node] = await db
    .select({ type: busabaseNodes.type })
    .from(busabaseNodes)
    .where(and(eq(busabaseNodes.spaceId, getContextSpaceId()), eq(busabaseNodes.id, nodeId)))
    .limit(1);
  if (!node) throw new ORPCError("NOT_FOUND", { message: "AirApp not found." });
  if (node.type !== "airapp")
    throw new ORPCError("BAD_REQUEST", {
      message: "Website environment settings are only available for AirApps.",
    });
};

/** A node-level grant never grants use of the workspace's credentials by itself. */
export const getSiteEnvironment = async (nodeId: string): Promise<AirAppSiteEnvironmentVO> => {
  await assertNodePermission(nodeId, "write");
  assertWorkspacePermission("write");
  await requireAirAppEnvironmentNode(nodeId);
  return getContextAirAppSiteHost()?.readEnvironment?.(nodeId) ?? NO_ENVIRONMENT;
};

export const saveSiteEnvironment = async (
  nodeId: string,
  bindings: AirAppSiteEnvironmentBinding[],
  directValues?: AirAppSiteDirectValueInput[],
): Promise<AirAppSiteEnvironmentVO> => {
  await assertNodePermission(nodeId, "write");
  assertWorkspacePermission("write");
  await requireAirAppEnvironmentNode(nodeId);
  const host = requireConfiguredHost();
  const before = await readBefore(() => host.readEnvironment?.(nodeId));
  const noted = async (saved: AirAppSiteEnvironmentVO) => {
    const entries = environmentEntries(saved);
    // A typed value counts as a change: whether it equals the stored one is not known here.
    const changed =
      !before ||
      !!directValues?.some((entry) => entry.value !== undefined) ||
      environmentEntries(before).join("\n") !== entries.join("\n");
    // How many, never the names or values: they are the space's credentials.
    if (changed) await noteSite("site.environment_updated", nodeId, { variables: entries.length });
    return saved;
  };
  if (host.saveEnvironmentWithValues)
    return noted(
      await host.saveEnvironmentWithValues(nodeId, {
        bindings,
        ...(directValues === undefined ? {} : { directValues }),
      }),
    );
  if (directValues?.length)
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "Direct website environment values are not supported on this deployment.",
    });
  if (!host.saveEnvironment) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "Website Vault bindings are not supported on this deployment.",
    });
  }
  return noted(await host.saveEnvironment(nodeId, bindings));
};

const NO_DOMAINS: AirAppSiteDomainsVO = {
  available: false,
  cnameTarget: null,
  bindings: [],
  primaryHostname: null,
  primarySupported: false,
};

/** Domain provider failures never affect the default address or publication state. */
export const getSiteDomains = async (nodeId: string): Promise<AirAppSiteDomainsVO> => {
  await assertNodePermission(nodeId, "write");
  return getContextAirAppSiteHost()?.readDomains?.(nodeId) ?? NO_DOMAINS;
};

/**
 * The level that decides what the PUBLIC sees: going live, turning a site back
 * on, rolling the live address back to another version, and putting the site
 * on an address (choosing its short one, binding a domain or making one primary).
 *
 * The same `manage` that sharing a node publicly demands (`setNodeShare`). A
 * live website is at least as public as a share link — always on, at a fixed
 * address — and it shows whatever the app reads, so it must not need less.
 * Everything that changes nothing public stays at `write`: editing the app,
 * the members-only preview, logs, and the ways of taking a site or an address
 * down (unpublish, unbinding a domain, clearing the short address), so any
 * editor can still pull it offline.
 *
 * Mirrored for API keys in `api-key-level.ts` (`airapps.siteGoLive` etc.).
 */
const SITE_PUBLISH_LEVEL = "manage" as const;

const hasDomain = (domains: AirAppSiteDomainsVO, hostname: string): boolean =>
  domains.bindings.some((binding) => binding.hostname === hostname);

const NO_ADDRESS: AirAppSiteAddressVO = {
  available: false,
  suffix: null,
  slug: null,
  address: null,
  generatedAddress: null,
};

export const getSiteAddress = async (nodeId: string): Promise<AirAppSiteAddressVO> => {
  await assertNodePermission(nodeId, "write");
  return getContextAirAppSiteHost()?.readAddress?.(nodeId) ?? NO_ADDRESS;
};

const requireShortAddresses = <T>(capability: T | undefined): T => {
  if (!capability) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "Short website addresses are not supported on this deployment.",
    });
  }
  return capability;
};

/** As restricted as taking a name, so nobody else can ask which names are in use. */
export const checkSiteAddress = async (
  nodeId: string,
  slug: string,
): Promise<AirAppSiteAddressCheckVO> => {
  await assertNodePermission(nodeId, SITE_PUBLISH_LEVEL);
  const { host } = await requireUsableHost(true);
  return requireShortAddresses(host.checkAddress)(nodeId, slug);
};

/** Goes live first: a name is for a website somebody can open, not for keeping. */
export const setSiteAddress = async (
  nodeId: string,
  slug: string,
): Promise<AirAppSiteAddressVO> => {
  await assertNodePermission(nodeId, SITE_PUBLISH_LEVEL);
  const { host } = await requireUsableHost(true);
  const setAddress = requireShortAddresses(host.setAddress);
  if (!(await host.readSite(nodeId)).liveVersion) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "Publish this website before choosing its short address.",
    });
  }
  const before = await readBefore(() => host.readAddress?.(nodeId));
  const next = await setAddress(nodeId, slug);
  if (!before || before.slug !== next.slug)
    await noteSite("site.address_updated", nodeId, { address: next.address });
  return next;
};

/** Like removing a domain: open to every editor, and whatever the plan. */
export const clearSiteAddress = async (nodeId: string): Promise<AirAppSiteAddressVO> => {
  await assertNodePermission(nodeId, "write");
  const setAddress = requireShortAddresses(getContextAirAppSiteHost()?.setAddress);
  const before = await readBefore(() => getContextAirAppSiteHost()?.readAddress?.(nodeId));
  const next = await setAddress(nodeId, null);
  if (!before || before.slug !== null)
    await noteSite("site.address_updated", nodeId, { address: next.address });
  return next;
};

export const bindSiteDomain = async (
  nodeId: string,
  hostname: string,
): Promise<AirAppSiteDomainsVO> => {
  await assertNodePermission(nodeId, SITE_PUBLISH_LEVEL);
  const { host } = await requireUsableHost(true);
  if (!host.bindDomain) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "Custom website domains are not configured on this deployment.",
    });
  }
  if (!(await host.readSite(nodeId)).liveVersion) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "Publish this website before connecting a custom domain.",
    });
  }
  const before = await readBefore(() => host.readDomains?.(nodeId));
  const domains = await host.bindDomain(nodeId, hostname);
  if (!before || !hasDomain(before, hostname))
    await noteSite("site.domain_connected", nodeId, { hostname });
  return domains;
};

export const unbindSiteDomain = async (
  nodeId: string,
  hostname: string,
): Promise<AirAppSiteDomainsVO> => {
  await assertNodePermission(nodeId, "write");
  const host = getContextAirAppSiteHost();
  if (!host?.unbindDomain) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "Custom website domains are not configured on this deployment.",
    });
  }
  const before = await readBefore(() => host.readDomains?.(nodeId));
  const domains = await host.unbindDomain(nodeId, hostname);
  if (!before || hasDomain(before, hostname))
    await noteSite("site.domain_disconnected", nodeId, { hostname });
  return domains;
};

/**
 * Chooses the custom domain the others redirect to, or clears it (`null`). Same
 * permission and plan as binding: it changes what the site's addresses answer.
 */
export const setSitePrimaryDomain = async (
  nodeId: string,
  hostname: string | null,
): Promise<AirAppSiteDomainsVO> => {
  await assertNodePermission(nodeId, SITE_PUBLISH_LEVEL);
  const { host } = await requireUsableHost(true);
  if (!host.setPrimaryDomain) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "Primary website domains are not supported on this deployment.",
    });
  }
  if (hostname !== null && !(await host.readSite(nodeId)).liveVersion) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "Publish this website before choosing a primary domain.",
    });
  }
  const before = await readBefore(() => host.readDomains?.(nodeId));
  const domains = await host.setPrimaryDomain(nodeId, hostname);
  if (!before || before.primaryHostname !== hostname)
    await noteSite("site.primary_domain_updated", nodeId, { hostname });
  return domains;
};

export const deploySitePreview = async (nodeId: string): Promise<AirAppSiteActionVO> => {
  await assertNodePermission(nodeId, "write");
  const { host, access } = await requireUsableHost();
  const loaded = await loadSite(nodeId);
  let record = await host.readSite(nodeId);
  if (!loaded.bundle) {
    return { outcome: "blocked", state: toState(nodeId, access, record, loaded) };
  }
  // Each member's own run still registers below: that is what lets them see it.
  if (
    record.previewVersion !== loaded.version ||
    !record.previewUpstream ||
    environmentStale(record, "preview")
  ) {
    assertEnvironmentDeploymentAccess(record);
    record = await host.deployPreview({
      nodeId,
      appName: await readAppName(nodeId),
      version: loaded.version,
      bundle: loaded.bundle,
      hasAppWorker: loaded.bundle.workerCode !== ASSETS_ONLY_WORKER,
    });
  }
  if (!record.previewUpstream) {
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "The site provider reported a preview with no address.",
    });
  }
  await registerLocalPreview(
    nodeId,
    currentPreviewOwner(),
    record.previewUpstream.target,
    record.previewUpstream.headers,
  );
  return { outcome: "ok", state: toState(nodeId, access, record, loaded) };
};

/**
 * Publishes the previewed files with the latest saved environment.
 *
 * The check is a content hash of what the files would deploy as now. If it equals
 * the preview, the bytes about to go up are byte-for-byte what the person looked
 * at. If it differs, nothing is uploaded and the caller is told, because quietly
 * previewing and publishing the new files would put something live unseen.
 * Vault bindings deliberately resolve again at publication, so a rotation does
 * not require previewing the same files again.
 */
export const goLiveWithSite = async (nodeId: string): Promise<AirAppSiteActionVO> => {
  await assertNodePermission(nodeId, SITE_PUBLISH_LEVEL);
  const { host, access } = await requireUsableHost(true);
  const record = await host.readSite(nodeId);
  assertEnvironmentDeploymentAccess(record);
  const loaded = await loadSite(nodeId);
  const state = (next: AirAppSiteRecord) => toState(nodeId, access, next, loaded);
  if (!record.previewVersion) return { outcome: "no-preview", state: state(record) };
  if (!loaded.bundle) return { outcome: "blocked", state: state(record) };
  if (loaded.version !== record.previewVersion) {
    return { outcome: "preview-stale", state: state(record) };
  }
  const live = await host.goLive({
    nodeId,
    appName: await readAppName(nodeId),
    version: loaded.version,
    bundle: loaded.bundle,
    hasAppWorker: loaded.bundle.workerCode !== ASSETS_ONLY_WORKER,
  });
  await noteSite("site.published", nodeId, { version: loaded.version });
  return { outcome: "ok", state: state(live) };
};

/** Back on for the version that was already live. Publishes nothing new. */
export const republishSite = async (nodeId: string): Promise<AirAppSiteActionVO> => {
  await assertNodePermission(nodeId, SITE_PUBLISH_LEVEL);
  const { host, access } = await requireUsableHost(true);
  const record = await host.readSite(nodeId);
  assertEnvironmentDeploymentAccess(record);
  const loaded = await loadSite(nodeId);
  if (!record.liveVersion) {
    return { outcome: "no-preview", state: toState(nodeId, access, record, loaded) };
  }
  const next = await host.setPublic(nodeId, true);
  if (!isLive(record)) await noteSite("site.published", nodeId, { version: record.liveVersion });
  return { outcome: "ok", state: toState(nodeId, access, next, loaded) };
};

/**
 * No plan check, on purpose: a space whose plan lapsed must still be able to take
 * its own site down. Everything that puts something up does check.
 */
export const unpublishSite = async (nodeId: string): Promise<AirAppSiteActionVO> => {
  await assertNodePermission(nodeId, "write");
  const host = requireConfiguredHost();
  const access = await resolveSiteAccess(host);
  const before = await readBefore(() => host.readSite(nodeId));
  const next = await host.setPublic(nodeId, false);
  if (!before || isLive(before)) await noteSite("site.unpublished", nodeId);
  return { outcome: "ok", state: toState(nodeId, access, next, await loadSite(nodeId)) };
};

/** History remains inspectable after a plan lapses; mutations still require entitlement. */
export const getSiteReleases = async (nodeId: string): Promise<AirAppSiteReleasesVO> => {
  await assertNodePermission(nodeId, "write");
  const host = getContextAirAppSiteHost();
  if (!host?.readReleases) {
    return { available: false, versions: [], history: [], status: "idle", lastError: null };
  }
  const releases = await host.readReleases(nodeId);
  const access = await resolveSiteAccess(host);
  const usable =
    access.engine === "available" &&
    !access.publicationLock &&
    !(await host.readSite(nodeId)).environmentDeploymentLock;
  return {
    ...releases,
    versions: releases.versions.map((release) => ({
      ...release,
      canRollback: release.canRollback && usable,
    })),
  };
};

/** Diagnostic reads use release-history access, even when a plan has lapsed. */
export const getSiteLogs = async (
  nodeId: string,
  version: string,
  signal?: AbortSignal,
): Promise<AirAppSiteLogsVO> => {
  await assertNodePermission(nodeId, "write");
  const host = getContextAirAppSiteHost();
  if (host?.readLogs) return host.readLogs(nodeId, version, signal);
  const now = Date.now();
  return {
    available: false,
    version,
    from: new Date(now - 24 * 60 * 60 * 1_000).toISOString(),
    to: new Date(now).toISOString(),
    entries: [],
    truncated: false,
  };
};

/** Restores saved production bytes. Current files may be invalid and are never rebuilt. */
export const rollbackSite = async (
  nodeId: string,
  version: string,
): Promise<AirAppSiteActionVO> => {
  await assertNodePermission(nodeId, SITE_PUBLISH_LEVEL);
  const { host, access } = await requireUsableHost(true);
  assertEnvironmentDeploymentAccess(await host.readSite(nodeId));
  if (!host.rollback) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "Release rollback is not available on this deployment.",
    });
  }
  const next = await host.rollback(nodeId, version, await readAppName(nodeId));
  await noteSite("site.rolled_back", nodeId, { version });
  let loaded: LoadedSite = { bundle: null, version: null, blockers: [] };
  try {
    loaded = await loadSite(nodeId);
  } catch (error) {
    console.error("[busabase] Could not read the draft after successful Site rollback", error);
  }
  return { outcome: "ok", state: toState(nodeId, access, next, loaded) };
};
