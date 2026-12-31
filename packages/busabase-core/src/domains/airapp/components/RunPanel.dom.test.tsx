// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ApiKeyPermissionLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { AirAppVO } from "busabase-contract/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { CoreI18nProvider, type CoreLocale } from "../../../i18n";
import { SubmitPermissionProvider } from "../../dashboard/components/split-submit-button";
import { DashboardVisitorProvider } from "../../dashboard/visitor-context";
import { useAirAppRunnerStore } from "../store/airapp-runner-store";
import { AirAppEngineAvailabilityProvider } from "./engine-availability-context";
import {
  AirAppRunControls,
  AirAppRunLogs,
  type AirAppRunnerState,
  AirAppRunPreview,
  AirAppServiceWorkerUnsupported,
  useAirAppFullscreen,
  useAirAppRunner,
} from "./RunPanel";

/**
 * `AirAppServiceWorkerUnsupported` is the recovery state for
 * `SERVICE_WORKER_UNAVAILABLE` (e.g. iOS in-app browsers such as WeCom, which
 * expose no `navigator.serviceWorker` at all). No in-app retry can fix this —
 * the only path forward is copying the current URL into a real browser — so
 * the copy action and its jsdom-unmockable fallback need a real DOM and a
 * real click; `renderToStaticMarkup` cannot exercise either.
 */
const renderUnsupported = (locale: CoreLocale = "en") =>
  render(
    <CoreI18nProvider locale={locale}>
      <AirAppServiceWorkerUnsupported />
    </CoreI18nProvider>,
  );

let written: string[] = [];

beforeEach(() => {
  written = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: (text: string) => {
        written.push(text);
        return Promise.resolve();
      },
    },
  });
});

afterEach(() => {
  cleanup();
});

describe("AirAppServiceWorkerUnsupported", () => {
  it("replaces the generic run failure when the runner reports the capability error", () => {
    const runner = {
      status: "error",
      logLines: [],
      previewUrl: null,
      error: "generic error that should not render",
      errorCode: "SERVICE_WORKER_UNAVAILABLE",
      engineLock: null,
      siteBlockers: null,
      runnerKind: "browser" as const,
      orpc: {} as never,
      run: vi.fn(),
      stop: vi.fn(),
      isBusy: false,
      isLive: false,
    } satisfies AirAppRunnerState;

    render(
      <CoreI18nProvider locale="en">
        <AirAppRunPreview airapp={null} runner={runner} showToolbar={false} />
      </CoreI18nProvider>,
    );

    expect(document.querySelector("[data-airapp-sw-unsupported]")).toBeTruthy();
    expect(screen.queryByText("generic error that should not render")).toBeNull();
    expect(screen.queryByText("Preview unavailable")).toBeNull();
  });

  it("copies the current page URL when the clipboard write succeeds", async () => {
    renderUnsupported();

    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));

    await vi.waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toBe(window.location.href);
    // Success has no manual-copy fallback to fall back to.
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it.each([
    ["en", "Copy link", "Couldn't copy the link. Select and copy it manually:"],
    ["zh-CN", "复制链接", "链接复制失败，请手动选中并复制："],
    ["zh-TW", "複製連結", "連結複製失敗，請手動選取並複製："],
    ["ja", "リンクをコピー", "リンクをコピーできませんでした。以下を選択してコピーしてください："],
  ] satisfies [CoreLocale, string, string][])(
    "falls back to a selectable link when the clipboard write rejects, in %s",
    async (locale, copyLabel, fallbackMessage) => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: () => Promise.reject(new Error("denied")),
        },
      });
      renderUnsupported(locale);

      fireEvent.click(screen.getByRole("button", { name: copyLabel }));

      const input = (await screen.findByRole("textbox")) as HTMLInputElement;
      expect(await screen.findByText(fallbackMessage)).toBeTruthy();
      expect(input.value).toBe(window.location.href);
      expect(input).toHaveProperty("readOnly", true);
      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(input.value.length);
    },
  );
});

describe("preview viewport continuity", () => {
  it.each(["site", "remote"] as const)(
    "keeps viewport state and refreshes the %s preview",
    (kind) => {
      const runner = {
        status: "ready",
        logLines: [],
        previewUrl: "/api/airapp-preview/app/",
        error: null,
        errorCode: null,
        engineLock: null,
        siteBlockers: null,
        runnerKind: kind,
        orpc: {} as never,
        run: vi.fn(),
        stop: vi.fn(),
        isBusy: false,
        isLive: true,
      } satisfies AirAppRunnerState;
      render(
        <CoreI18nProvider locale="en">
          <AirAppRunPreview airapp={null} runner={runner} />
        </CoreI18nProvider>,
      );
      const frame = screen.getByTitle("AirApp preview") as HTMLIFrameElement;
      frame.dataset.inPageState = "unsaved input";
      expect(document.querySelectorAll("[data-airapp-run-toolbar]")).toHaveLength(1);
      expect(document.querySelector("[data-airapp-preview-tools]")).toBeNull();
      const openMenu = () =>
        fireEvent.pointerDown(screen.getByRole("button", { name: "Preview & publish" }), {
          button: 0,
          ctrlKey: false,
          pointerType: "mouse",
        });
      openMenu();
      fireEvent.click(screen.getByRole("menuitemradio", { name: "Mobile" }));
      expect(document.querySelector('[data-airapp-preview-viewport="mobile"]')).toBeTruthy();
      expect(screen.getByTitle("AirApp preview")).toBe(frame);
      openMenu();
      fireEvent.click(screen.getByRole("menuitemradio", { name: "Desktop" }));
      expect(screen.getByTitle("AirApp preview")).toBe(frame);
      expect(frame.dataset.inPageState).toBe("unsaved input");
      const navigate = vi.spyOn(frame, "src", "set");
      const refresh = screen.getByRole("button", { name: "Refresh website preview" });
      const enterFullscreen = screen.getByRole("button", { name: "Enter fullscreen" });
      expect(refresh.nextElementSibling).toBe(enterFullscreen);
      expect(enterFullscreen.nextElementSibling).toBe(
        screen.getByRole("button", { name: "Preview & publish" }),
      );
      fireEvent.click(refresh);
      if (kind === "site") {
        expect(runner.run).toHaveBeenCalledExactlyOnceWith({ sitePreview: true });
        expect(navigate).not.toHaveBeenCalled();
      } else {
        expect(navigate).toHaveBeenCalledExactlyOnceWith(runner.previewUrl);
        expect(runner.run).not.toHaveBeenCalled();
        expect(refresh).toHaveProperty("disabled", true);
      }
      expect(runner.stop).not.toHaveBeenCalled();
      fireEvent.load(frame);
      expect(refresh).toHaveProperty("disabled", false);
      openMenu();
      expect(screen.queryByRole("menuitem", { name: "Refresh website preview" })).toBeNull();
    },
  );
});

/**
 * Regression cover for the reload trap: `?fullscreen=1` restores the
 * full-viewport overlay immediately, but the runner restarts from `idle`, so
 * `previewUrl` is null for as long as install/start takes — and forever if the
 * run fails. The exit control used to be gated on that same `previewUrl`,
 * which left the user pinned behind a full-screen surface with no visible way
 * back. Readiness may gate *entering* fullscreen; it must never gate leaving.
 */
const notReadyRunner = (
  status: AirAppRunnerState["status"],
  error: string | null = null,
): AirAppRunnerState => ({
  status,
  logLines: [],
  previewUrl: null,
  error,
  errorCode: null,
  engineLock: null,
  siteBlockers: null,
  runnerKind: "browser" as const,
  orpc: {} as never,
  run: vi.fn(),
  stop: vi.fn(),
  isBusy: status === "installing" || status === "starting",
  isLive: false,
});

const openPreviewMenu = (name: string | RegExp = /Preview & publish|More actions/) =>
  fireEvent.pointerDown(screen.getByRole("button", { name }), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });

describe("actual run engine inside the preview menu", () => {
  const renderControls = (
    runner: AirAppRunnerState,
    locale: CoreLocale = "en",
    airapp: AirAppVO | null = null,
  ) => {
    const view = render(
      <CoreI18nProvider locale={locale}>
        <AirAppRunControls
          airapp={airapp}
          fullscreenState={{ fullscreen: false, setFullscreen: vi.fn() }}
          runner={runner}
          showPinToSidePanel={false}
          showSitePublish={false}
        />
      </CoreI18nProvider>,
    );
    expect(document.querySelector("[data-airapp-engine]")).toBeNull();
    openPreviewMenu(
      runner.runnerKind === "browser"
        ? locale === "zh-CN"
          ? "更多操作"
          : "More actions"
        : locale === "zh-CN"
          ? "预览与发布"
          : "Preview & publish",
    );
    return view;
  };

  it.each([
    ["browser", "In browser"],
    ["local", "This machine"],
    ["remote", "Cloud sandbox"],
    ["site", "Website"],
  ] as const)(
    "identifies the actual %s engine as readable information inside the menu",
    (kind, name) => {
      renderControls({ ...notReadyRunner("ready"), runnerKind: kind, isLive: true });
      const indicator = screen.getByRole("status", { name: `Engine: ${name} · Running` });
      expect(indicator.getAttribute("data-airapp-engine")).toBe(kind);
      expect(indicator.closest('[role="menu"]')).toBe(screen.getByRole("menu"));
      expect(indicator.textContent).toContain(name);
      expect(
        screen.getByRole("menu", {
          name: kind === "browser" ? "More actions" : "Preview & publish",
        }),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Sites" })).toBeNull();
    },
  );

  it("shows the actual fallback engine even when the node requests another engine", () => {
    const airapp = {
      node: { id: "fallback", settings: { airappEngine: "remote" } },
      files: [],
    } as unknown as AirAppVO;
    renderControls(
      { ...notReadyRunner("ready"), runnerKind: "browser", isLive: true },
      "en",
      airapp,
    );
    expect(screen.getByRole("status", { name: "Engine: In browser · Running" })).toBeTruthy();
    expect(document.querySelector('[data-airapp-engine="remote"]')).toBeNull();
  });

  it("does not mistake an idle entry's default kind for an active browser engine", () => {
    renderControls(notReadyRunner("idle"));
    expect(screen.getByRole("status", { name: "Engine: Not run yet" })).toBeTruthy();
    expect(document.querySelector('[data-airapp-engine="browser"]')).toBeNull();
    expect(document.querySelector('[data-airapp-engine="unresolved"]')).toBeTruthy();
  });

  it("labels a failed attempt without announcing it as running", () => {
    renderControls({ ...notReadyRunner("error"), runnerKind: "remote" });
    expect(screen.getByRole("status", { name: "Engine: Cloud sandbox · Failed" })).toBeTruthy();
    expect(screen.queryByRole("status", { name: /Running/ })).toBeNull();
  });

  it("identifies a locked engine without claiming the run succeeded", () => {
    renderControls({
      ...notReadyRunner("error"),
      runnerKind: "remote",
      engineLock: { engine: "remote", planLabel: "Plus" },
    });
    expect(
      screen.getByRole("status", {
        name: "Engine: Cloud sandbox · Upgrade to Plus to run this app",
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("status", { name: /Running/ })).toBeNull();
  });

  it("localizes both the engine identity and the action menu in Chinese", () => {
    renderControls({ ...notReadyRunner("ready"), runnerKind: "remote", isLive: true }, "zh-CN");
    expect(screen.getByRole("status", { name: "运行引擎: 云端沙箱 · 运行中" })).toBeTruthy();
    expect(screen.getByRole("menu", { name: "预览与发布" })).toBeTruthy();
  });
});

describe("ready-state refresh and preview actions", () => {
  const readyRunner = (): AirAppRunnerState => ({
    ...notReadyRunner("ready"),
    previewUrl: "/api/airapp-preview/app/",
    isLive: true,
  });

  it("places restart and fullscreen directly before More and keeps stop and fullscreen in the menu", () => {
    const runner = readyRunner();
    const fullscreen = { fullscreen: false, setFullscreen: vi.fn() };
    render(
      <CoreI18nProvider locale="en">
        <AirAppRunControls airapp={null} fullscreenState={fullscreen} runner={runner} />
      </CoreI18nProvider>,
    );
    expect(screen.getAllByRole("button")).toHaveLength(3);
    const restart = screen.getByRole("button", { name: "Restart" });
    const enterFullscreen = screen.getByRole("button", { name: "Enter fullscreen" });
    expect(restart.nextElementSibling).toBe(enterFullscreen);
    expect(enterFullscreen.nextElementSibling).toBe(
      screen.getByRole("button", { name: "More actions" }),
    );
    expect(screen.queryByRole("button", { name: "Refresh website preview" })).toBeNull();
    fireEvent.click(restart);
    expect(runner.run).toHaveBeenCalledOnce();
    fireEvent.click(enterFullscreen);
    expect(fullscreen.setFullscreen).toHaveBeenCalledExactlyOnceWith(true);
    openPreviewMenu();
    expect(screen.queryByRole("menuitem", { name: "Restart" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Refresh website preview" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Enter fullscreen" }));
    expect(fullscreen.setFullscreen).toHaveBeenCalledTimes(2);
    expect(fullscreen.setFullscreen).toHaveBeenLastCalledWith(true);
    openPreviewMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Stop" }));
    expect(runner.stop).toHaveBeenCalledOnce();
  });

  it("hides the toolbar fullscreen button while already fullscreen", () => {
    render(
      <CoreI18nProvider locale="en">
        <AirAppRunControls
          airapp={null}
          fullscreenState={{ fullscreen: true, setFullscreen: vi.fn() }}
          runner={readyRunner()}
        />
      </CoreI18nProvider>,
    );
    expect(screen.getByRole("button", { name: "Restart" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enter fullscreen" })).toBeNull();
  });

  it("retains the useful primary run or retry action while the app is not ready", () => {
    const runner = notReadyRunner("error");
    render(
      <CoreI18nProvider locale="en">
        <AirAppRunControls
          airapp={null}
          fullscreenState={{ fullscreen: false, setFullscreen: vi.fn() }}
          runner={runner}
        />
      </CoreI18nProvider>,
    );
    expect(screen.queryByRole("button", { name: "Refresh website preview" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Restart" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    expect(runner.run).toHaveBeenCalledOnce();
  });

  const app = {
    node: { id: "release-node", name: "Customer desk", slug: "customer-desk", settings: {} },
    files: [],
  } as unknown as AirAppVO;
  const renderSiteMenu = ({
    permission = "manage",
    anonymous = false,
    offered = true,
    orpc = {} as BusabaseQueryUtils,
    client = new QueryClient(),
    kind = "browser",
  }: {
    permission?: ApiKeyPermissionLevel;
    anonymous?: boolean;
    offered?: boolean;
    orpc?: BusabaseQueryUtils;
    client?: QueryClient;
    kind?: "browser" | "site";
  } = {}) =>
    render(
      <CoreI18nProvider locale="en">
        <QueryClientProvider client={client}>
          <Router>
            <SubmitPermissionProvider permissionLevel={permission}>
              <DashboardVisitorProvider visitorKind={anonymous ? "anonymous" : "member"}>
                <AirAppEngineAvailabilityProvider
                  engines={offered ? ["browser", "site"] : ["browser"]}
                >
                  <AirAppRunControls
                    airapp={app}
                    fullscreenState={{ fullscreen: false, setFullscreen: vi.fn() }}
                    runner={{ ...readyRunner(), runnerKind: kind, orpc }}
                    showPinToSidePanel={false}
                    showSitePublish={false}
                  />
                </AirAppEngineAvailabilityProvider>
              </DashboardVisitorProvider>
            </SubmitPermissionProvider>
          </Router>
        </QueryClientProvider>
      </CoreI18nProvider>,
    );

  it("opens release management in the persistent node settings dialog after the menu closes", async () => {
    const detailOptions = vi.fn(() => ({
      queryKey: ["node", "release-node"],
      queryFn: () => new Promise(() => undefined),
    }));
    const orpc = {
      nodes: { get: { queryOptions: detailOptions } },
      airapps: {
        siteAddress: {
          queryOptions: () => ({
            queryKey: ["site-address"],
            queryFn: async () => ({ available: false, suffix: null, slug: null }),
          }),
        },
        siteDomains: {
          queryOptions: () => ({ queryKey: ["domains", "release-node"] }),
        },
        siteState: {
          queryOptions: () => ({
            queryKey: ["site", "release-node"],
            queryFn: async () => ({
              engine: "available",
              address: null,
              blockers: [],
              publication: "live",
            }),
          }),
        },
        siteReleases: {
          queryOptions: () => ({
            queryKey: ["releases", "release-node"],
            queryFn: async () => ({ available: true, status: "idle", versions: [], history: [] }),
          }),
        },
      },
    } as unknown as BusabaseQueryUtils;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderSiteMenu({ orpc, client, kind: "site" });
    expect(detailOptions).not.toHaveBeenCalled();
    const trigger = screen.getByRole("button", { name: "Preview & publish" });
    openPreviewMenu();
    const releaseItem = screen.getByRole("menuitem", { name: "Deployments" });
    releaseItem.focus();
    expect(document.activeElement).toBe(releaseItem);
    fireEvent.click(releaseItem);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Customer desk")).toBeTruthy();
    expect(
      await within(dialog).findByText("Keep the current version and up to 5 historical versions."),
    ).toBeTruthy();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(detailOptions).toHaveBeenCalledWith({
      input: { nodeId: "customer-desk", type: "airapp" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(await screen.findByRole("menu")).toBeTruthy();
    view.unmount();
    client.clear();
  });

  it.each([
    ["a read-only member", "read", false, true],
    ["an anonymous visitor", "manage", true, true],
    ["a deployment without websites", "manage", false, false],
  ] as const)(
    "does not offer release management to %s",
    (_label, permission, anonymous, offered) => {
      const view = renderSiteMenu({
        permission,
        anonymous,
        offered,
        kind: offered ? "site" : "browser",
      });
      openPreviewMenu();
      expect(screen.queryByRole("menuitem", { name: "Deployments" })).toBeNull();
      view.unmount();
    },
  );
});

const translationBoundary = (element: Element) => element.closest('[translate="no"].notranslate');

/**
 * Edge/Chromium translation replaces text nodes with its own elements. Model
 * that behavior while respecting the same opt-out signals as the browser.
 */
const emulateBrowserTranslation = (root: HTMLElement): number => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const candidates: Text[] = [];
  let current = walker.nextNode();
  while (current) {
    if (current instanceof Text && current.data.trim()) candidates.push(current);
    current = walker.nextNode();
  }

  let translated = 0;
  for (const textNode of candidates) {
    const parent = textNode.parentElement;
    if (!parent || translationBoundary(parent)) continue;
    const translatedText = document.createElement("font");
    translatedText.dataset.browserTranslation = "true";
    translatedText.textContent = textNode.data;
    parent.replaceChild(translatedText, textNode);
    translated += 1;
  }
  return translated;
};

describe("AirApp browser-translation boundaries", () => {
  it("protects changing host UI while leaving the guest iframe translatable", () => {
    const installing = notReadyRunner("installing");
    const ready: AirAppRunnerState = {
      ...notReadyRunner("ready"),
      previewUrl: "https://example.test/airapp",
      isLive: true,
    };
    const view = render(
      <CoreI18nProvider locale="en">
        <p>Workspace shell</p>
        <AirAppRunPreview airapp={null} runner={installing} showToolbar />
        <AirAppRunLogs runner={installing} />
      </CoreI18nProvider>,
    );

    const controls = view.container.querySelector('[data-airapp-run-status="installing"]');
    const pending = view.container.querySelector('[data-airapp-preview-status="installing"]');
    const logs = screen.getByText("Install and start output streams here while the AirApp runs.");
    expect(controls && translationBoundary(controls)).toBeTruthy();
    expect(pending && translationBoundary(pending)).toBeTruthy();
    expect(translationBoundary(logs)).toBeTruthy();

    // The harness really changes ordinary host text, while the live runner
    // regions above stay untouched because they opt out of browser translation.
    expect(emulateBrowserTranslation(view.container)).toBeGreaterThan(0);

    expect(() =>
      view.rerender(
        <CoreI18nProvider locale="en">
          <p>Workspace shell</p>
          <AirAppRunPreview airapp={null} runner={ready} showToolbar />
          <AirAppRunLogs runner={ready} />
        </CoreI18nProvider>,
      ),
    ).not.toThrow();

    const iframe = view.container.querySelector('iframe[title="AirApp preview"]');
    expect(iframe).toBeTruthy();
    expect(iframe?.closest('[translate="no"], .notranslate')).toBeNull();
  });

  it("protects error, idle and unsupported-browser states", () => {
    const failed = notReadyRunner("error", "runner failed");
    const view = render(
      <CoreI18nProvider locale="en">
        <AirAppRunPreview airapp={null} runner={failed} showToolbar={false} />
      </CoreI18nProvider>,
    );

    expect(translationBoundary(screen.getByText("runner failed"))).toBeTruthy();
    expect(
      translationBoundary(screen.getByText("The AirApp failed to start. Check the logs below.")),
    ).toBeTruthy();

    view.rerender(
      <CoreI18nProvider locale="en">
        <AirAppRunPreview airapp={null} runner={notReadyRunner("idle")} showToolbar={false} />
      </CoreI18nProvider>,
    );
    expect(
      translationBoundary(screen.getByText("Run this AirApp to see its live preview here.")),
    ).toBeTruthy();

    view.rerender(
      <CoreI18nProvider locale="en">
        <AirAppServiceWorkerUnsupported />
      </CoreI18nProvider>,
    );
    const unsupported = view.container.querySelector("[data-airapp-sw-unsupported]");
    expect(unsupported && translationBoundary(unsupported)).toBeTruthy();
  });
});

/** Mirrors AirAppDetailView's URL-backed wiring (`syncWithUrl: true`). */
function UrlBackedPreview({ runner }: { runner: AirAppRunnerState }) {
  const fullscreenState = useAirAppFullscreen({ syncWithUrl: true });
  return (
    <AirAppRunPreview
      airapp={null}
      fullscreenState={fullscreenState}
      runner={runner}
      showToolbar={false}
    />
  );
}

describe("AirAppRunPreview fullscreen exit", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it.each([
    ["installing", null],
    ["starting", null],
    ["error", "boom"],
  ] satisfies [AirAppRunnerState["status"], string | null][])(
    "keeps the exit control reachable while the preview is not ready (status=%s)",
    (status, error) => {
      const setFullscreen = vi.fn();

      render(
        <CoreI18nProvider locale="en">
          <AirAppRunPreview
            airapp={null}
            fullscreenState={{ fullscreen: true, setFullscreen }}
            runner={notReadyRunner(status, error)}
            showToolbar={false}
          />
        </CoreI18nProvider>,
      );

      const exit = screen.getByRole("button", { name: "Exit fullscreen" });
      fireEvent.click(exit);
      expect(setFullscreen).toHaveBeenCalledWith(false);
    },
  );

  it("offers a way out after a reload restores fullscreen from the URL", () => {
    window.history.replaceState(null, "", "/airapps/demo?fullscreen=1");

    render(
      <CoreI18nProvider locale="en">
        <UrlBackedPreview runner={notReadyRunner("installing")} />
      </CoreI18nProvider>,
    );

    // The overlay really is covering the viewport, so the exit control is the
    // only affordance left — the detail-view header is behind it.
    expect(document.querySelector('[data-airapp-fullscreen="true"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Exit fullscreen" }));

    expect(new URLSearchParams(window.location.search).get("fullscreen")).toBeNull();
    expect(document.querySelector('[data-airapp-fullscreen="true"]')).toBeNull();
  });

  it("still refuses to offer *entering* fullscreen before the preview is ready", () => {
    render(
      <CoreI18nProvider locale="en">
        <AirAppRunPreview
          airapp={null}
          fullscreenState={{ fullscreen: false, setFullscreen: vi.fn() }}
          runner={notReadyRunner("installing")}
          showToolbar
        />
      </CoreI18nProvider>,
    );

    expect(screen.queryByRole("button", { name: "Enter fullscreen" })).toBeNull();
  });
});

/**
 * A Free Cloud space opening a Python AirApp (or one whose `airapp.json`
 * requires `remote`): the deployment could run it, the space's plan does not
 * include the engine. That must read as "upgrade to run this", with the host's
 * upgrade action — not as the generic failure banner over "failed to start".
 */
describe("AirAppEnginePlanLocked", () => {
  const lockedRunner = (): AirAppRunnerState => ({
    ...notReadyRunner("error", "Upgrade to Plus to run this app"),
    engineLock: { engine: "remote", planLabel: "Plus" },
  });

  it("replaces the failure banner with an upgrade state that opens the host's upgrade", () => {
    const onUpgrade = vi.fn();
    render(
      <CoreI18nProvider locale="en">
        <AirAppEngineAvailabilityProvider
          engines={["browser", "remote"]}
          planGate={{ lockedEngines: ["remote"], planLabel: "Plus", onUpgrade }}
        >
          <AirAppRunPreview airapp={null} runner={lockedRunner()} showToolbar={false} />
        </AirAppEngineAvailabilityProvider>
      </CoreI18nProvider>,
    );

    const state = document.querySelector('[data-airapp-engine-locked="remote"]');
    expect(state).toBeTruthy();
    expect(screen.getByText("Upgrade to Plus to run this app")).toBeTruthy();
    expect(
      screen.getByText(
        "Cloud sandbox isn't included in this space's plan, and this app needs it to run.",
      ),
    ).toBeTruthy();
    // Neither the generic banner nor the dead-end "failed to start" copy.
    expect(screen.queryByText("The AirApp failed to start. Check the logs below.")).toBeNull();
    expect(screen.getAllByText("Upgrade to Plus to run this app")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Plus" }));
    expect(onUpgrade).toHaveBeenCalledOnce();
  });

  it("does not call a locked app a failed run, nor offer to run it again", () => {
    function LockedControls() {
      const fullscreenState = useAirAppFullscreen();
      return (
        <AirAppRunControls
          airapp={null}
          fullscreenState={fullscreenState}
          runner={lockedRunner()}
        />
      );
    }
    render(
      <CoreI18nProvider locale="en">
        <AirAppEngineAvailabilityProvider
          engines={["browser", "remote"]}
          planGate={{ lockedEngines: ["remote"], planLabel: "Plus" }}
        >
          <LockedControls />
        </AirAppEngineAvailabilityProvider>
      </CoreI18nProvider>,
    );

    expect(screen.queryByText("Upgrade required")).toBeNull();
    expect(screen.queryByText("Failed")).toBeNull();
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
  });

  it("still explains the lock when the host offers no upgrade action", () => {
    render(
      <CoreI18nProvider locale="ja">
        <AirAppEngineAvailabilityProvider
          engines={["browser", "remote"]}
          planGate={{ lockedEngines: ["remote"], planLabel: "Plus" }}
        >
          <AirAppRunPreview airapp={null} runner={lockedRunner()} showToolbar={false} />
        </AirAppEngineAvailabilityProvider>
      </CoreI18nProvider>,
    );

    expect(
      screen.getByText("このアプリを実行するには Plus にアップグレードしてください"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /アップグレード/ })).toBeNull();
  });
});

/**
 * The whole path, not just the leaf: opening an AirApp auto-runs it, so a
 * remote-only app in a Free space must land on the upgrade state by itself —
 * without ever constructing a runner, browser or otherwise.
 */
describe("opening a remote-only AirApp in a space whose plan locks remote", () => {
  const NODE_ID = "airapp-requires-remote";
  const airapp = {
    node: { id: NODE_ID, name: "Needs a machine", slug: "needs-a-machine", settings: {} },
    files: [{ path: "airapp.json" }, { path: "package.json" }],
  } as unknown as AirAppVO;
  const readFile = vi.fn(async () => ({
    encoding: "utf8",
    content: JSON.stringify({ runtime: "node", requiredEngine: "remote" }),
  }));
  const orpc = { fileTrees: { readFile: { call: readFile } } } as unknown as BusabaseQueryUtils;

  function Harness() {
    const runner = useAirAppRunner({ orpc, airapp });
    return <AirAppRunPreview airapp={airapp} runner={runner} showToolbar={false} />;
  }

  afterEach(() => {
    useAirAppRunnerStore.getState().disposeEntry(NODE_ID);
  });

  it("auto-runs straight into the upgrade state", async () => {
    const onUpgrade = vi.fn();
    render(
      <CoreI18nProvider locale="en">
        <AirAppEngineAvailabilityProvider
          engines={["browser", "remote"]}
          planGate={{ lockedEngines: ["remote"], planLabel: "Plus", onUpgrade }}
        >
          <Harness />
        </AirAppEngineAvailabilityProvider>
      </CoreI18nProvider>,
    );

    expect(await screen.findByText("Upgrade to Plus to run this app")).toBeTruthy();
    expect(useAirAppRunnerStore.getState().entries[NODE_ID]).toMatchObject({
      status: "error",
      runner: null,
      runnerKind: "remote",
      engineLock: { engine: "remote", planLabel: "Plus" },
    });
    expect(screen.queryByText(/Sandock is not configured/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Plus" }));
    expect(onUpgrade).toHaveBeenCalledOnce();
  });
});
