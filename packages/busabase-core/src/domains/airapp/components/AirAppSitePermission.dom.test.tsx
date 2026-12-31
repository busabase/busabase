// @vitest-environment jsdom
import { ORPCError } from "@orpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ApiKeyPermissionLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { AirAppSiteStateVO } from "busabase-contract/domains/airapp/contract";
import type { AirAppVO } from "busabase-contract/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { coreMessagesEn } from "../../../i18n/messages";
import { SubmitPermissionProvider } from "../../dashboard/components/split-submit-button";
import {
  AirAppSiteEnvironmentSettings,
  AirAppSiteGoLive,
  AirAppSiteSettings,
  canGoLive,
  goLiveNote,
} from "./AirAppSiteControls";
import { AirAppEngineAvailabilityProvider } from "./engine-availability-context";
import { AirAppRunControls, type AirAppRunnerState } from "./RunPanel";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("./AirAppSiteDomains", () => ({ AirAppSiteDomains: () => null }));
vi.mock("./AirAppSiteEnvironment", () => ({
  AirAppSiteEnvironment: () => <p>Editable environment</p>,
}));
const clients: QueryClient[] = [];
const state = (isPublic = false, locked = true): AirAppSiteStateVO => ({
  engine: "available",
  address: "https://site.test",
  publication: isPublic ? "live" : "not-live",
  isPublic,
  previewUrl: "/api/airapp-preview/node/",
  previewVersion: "v1",
  liveVersion: "v1",
  currentVersion: "v1",
  previewStale: false,
  previewDeployedAt: null,
  liveDeployedAt: null,
  blockers: [],
  environmentDeploymentLock: locked ? { reason: "SPACE_VAULT_MANAGE_REQUIRED" } : null,
});
const mount = (initial = state(), permission: ApiKeyPermissionLevel = "manage") => {
  let stored = initial;
  const republish = vi.fn(async () => ({ outcome: "ok", state: stored }));
  const unpublish = vi.fn(async () => {
    stored = { ...stored, isPublic: false };
    return { outcome: "ok", state: stored };
  });
  const orpc = {
    airapps: {
      siteState: {
        queryOptions: () => ({ queryKey: ["site", "node"], queryFn: async () => stored }),
      },
      siteAddress: {
        queryOptions: () => ({
          queryKey: ["site-address"],
          queryFn: async () => ({ available: false, suffix: null, slug: null }),
        }),
      },
      siteRepublish: { call: republish },
      siteUnpublish: { call: unpublish },
    },
  } as unknown as BusabaseQueryUtils;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  render(
    <CoreI18nProvider locale="en">
      <QueryClientProvider client={client}>
        <SubmitPermissionProvider permissionLevel={permission}>
          <AirAppSiteSettings nodeId="node" orpc={orpc} />
          <AirAppSiteEnvironmentSettings nodeId="node" orpc={orpc} />
        </SubmitPermissionProvider>
      </QueryClientProvider>
    </CoreI18nProvider>,
  );
  return { republish, unpublish };
};
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});

describe("website publishing permission controls", () => {
  it("requires a manager for publication while leaving direct-only sites unchanged", () => {
    expect(canGoLive({ ...state(), liveVersion: null })).toBe(false);
    expect(goLiveNote(coreMessagesEn, state())).toBe(
      coreMessagesEn.airapp.site.environment.manageRequired,
    );
    expect(canGoLive({ ...state(false, false), liveVersion: null })).toBe(true);
  });
  it("disables restoring a public site and explains the permission without blocking environment edits", async () => {
    const { republish } = mount();
    await screen.findByText(coreMessagesEn.airapp.site.environment.manageRequired);
    expect(screen.getByRole<HTMLButtonElement>("switch").disabled).toBe(true);
    expect(screen.getByText("Editable environment")).toBeTruthy();
    expect(republish).not.toHaveBeenCalled();
  });
  it("keeps taking a published site offline available to its ordinary writer", async () => {
    const { unpublish, republish } = mount(state(true));
    const toggle = await screen.findByRole<HTMLButtonElement>("switch");
    expect(toggle.disabled).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() => expect(unpublish).toHaveBeenCalledTimes(1));
    expect(republish).not.toHaveBeenCalled();
  });
  it("keeps direct-only restoration working and suppresses a second attempt after a permission race", async () => {
    const { republish } = mount(state(false, false));
    const toggle = await screen.findByRole<HTMLButtonElement>("switch");
    expect(toggle.disabled).toBe(false);
    republish.mockRejectedValueOnce(new ORPCError("FORBIDDEN"));
    fireEvent.click(toggle);
    await screen.findByText(coreMessagesEn.airapp.site.environment.forbidden);
    expect(toggle.disabled).toBe(true);
    expect(republish).toHaveBeenCalledTimes(1);
  });
  it("keeps Site retries manual before and after removing Space bindings clears the permission lock", async () => {
    const queryKey = ["site", "permission-node"];
    const read = vi.fn(async () => state());
    const orpc = {
      airapps: {
        siteState: { queryOptions: () => ({ queryKey, queryFn: read }) },
        siteAddress: {
          queryOptions: () => ({
            queryKey: ["site-address"],
            queryFn: async () => ({ available: false, suffix: null, slug: null }),
          }),
        },
        siteDomains: {
          queryOptions: () => ({ queryKey: ["domains"], queryFn: async () => ({ bindings: [] }) }),
        },
      },
    } as unknown as BusabaseQueryUtils;
    const run = vi.fn();
    const runner = {
      status: "error",
      previewUrl: null,
      runnerKind: "site",
      logLines: [],
      error: "denied",
      errorCode: null,
      engineLock: null,
      siteBlockers: null,
      siteAccessDenied: "space-vault-manage",
      orpc,
      run,
      stop: vi.fn(),
      isBusy: false,
      isLive: false,
    } satisfies AirAppRunnerState;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    clients.push(client);
    const app = {
      node: { id: "permission-node", name: "Website" },
      files: [],
    } as unknown as AirAppVO;
    render(
      <CoreI18nProvider locale="en">
        <QueryClientProvider client={client}>
          <SubmitPermissionProvider permissionLevel="write">
            <AirAppEngineAvailabilityProvider engines={["site"]}>
              <AirAppRunControls
                airapp={app}
                fullscreenState={{ fullscreen: false, setFullscreen: vi.fn() }}
                runner={runner}
                showPinToSidePanel={false}
                showSitePublish={false}
              />
            </AirAppEngineAvailabilityProvider>
          </SubmitPermissionProvider>
        </QueryClientProvider>
      </CoreI18nProvider>,
    );
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const retry = screen.getByRole<HTMLButtonElement>("button", {
      name: coreMessagesEn.airapp.runAgain,
    });
    expect(retry.disabled).toBe(false);
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(retry);
    expect(run).toHaveBeenCalledExactlyOnceWith({ sitePreview: true });
    client.setQueryData(queryKey, state(false, false));
    expect(run).toHaveBeenCalledTimes(1);
    fireEvent.click(await screen.findByRole("button", { name: coreMessagesEn.airapp.runAgain }));
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith({ sitePreview: true });
  });
});

describe("turning a website back on needs manage", () => {
  const note = coreMessagesEn.airapp.site.publish.ownerOrAdminRequired;
  const manageNote = () => document.querySelector("[data-airapp-site-publish-manage-required]");

  it("keeps a write-only member's switch off and explains who can turn it on", async () => {
    const { republish } = mount(state(false, false), "write");
    await screen.findByText(note);
    const toggle = screen.getByRole<HTMLButtonElement>("switch");
    expect(toggle.disabled).toBe(true);
    expect(manageNote()?.textContent).toBe(note);
    fireEvent.click(toggle);
    expect(republish).not.toHaveBeenCalled();
  });

  it("still lets a write-only member take a live site offline, with no note", async () => {
    const { unpublish, republish } = mount(state(true, false), "write");
    const toggle = await screen.findByRole<HTMLButtonElement>("switch");
    expect(toggle.disabled).toBe(false);
    expect(manageNote()).toBeNull();
    fireEvent.click(toggle);
    await waitFor(() => expect(unpublish).toHaveBeenCalledTimes(1));
    expect(republish).not.toHaveBeenCalled();
  });

  it("lets a manager turn the site back on, with no note", async () => {
    const { republish } = mount(state(false, false), "manage");
    const toggle = await screen.findByRole<HTMLButtonElement>("switch");
    expect(toggle.disabled).toBe(false);
    expect(manageNote()).toBeNull();
    fireEvent.click(toggle);
    await waitFor(() => expect(republish).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["write", true],
    ["manage", false],
  ] as const)("gates the toolbar Go live button for a %s member", async (permission, gated) => {
    const ready: AirAppSiteStateVO = {
      ...state(false, false),
      liveVersion: null,
      publication: "not-live",
    };
    const goLive = vi.fn(async () => ({ outcome: "ok", state: ready }));
    const orpc = {
      airapps: {
        siteState: {
          queryOptions: () => ({ queryKey: ["site", "go-live"], queryFn: async () => ready }),
        },
        siteAddress: {
          queryOptions: () => ({
            queryKey: ["site-address"],
            queryFn: async () => ({ available: false, suffix: null, slug: null }),
          }),
        },
        siteDomains: {
          queryOptions: () => ({
            queryKey: ["domains", "go-live"],
            queryFn: async () => ({ bindings: [] }),
          }),
        },
        siteGoLive: { call: goLive },
        siteReleases: { queryOptions: () => ({ queryKey: ["releases", "go-live"] }) },
      },
    } as unknown as BusabaseQueryUtils;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    clients.push(client);
    render(
      <CoreI18nProvider locale="en">
        <QueryClientProvider client={client}>
          <SubmitPermissionProvider permissionLevel={permission}>
            <AirAppSiteGoLive filesRevision="v1" nodeId="node" orpc={orpc} runStatus="idle" />
          </SubmitPermissionProvider>
        </QueryClientProvider>
      </CoreI18nProvider>,
    );
    const button = await screen.findByRole<HTMLButtonElement>("button", {
      name: coreMessagesEn.airapp.site.goLive,
    });
    expect(button.disabled).toBe(gated);
    expect(document.querySelector("[data-airapp-site-note]")?.textContent ?? null).toBe(
      gated ? note : null,
    );
    fireEvent.click(button);
    if (gated) expect(goLive).not.toHaveBeenCalled();
    else await waitFor(() => expect(goLive).toHaveBeenCalledTimes(1));
  });
});
