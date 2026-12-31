// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ApiKeyPermissionLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import {
  type AirAppSiteDomainBindingVO,
  type AirAppSiteDomainIssue,
  type AirAppSiteDomainsVO,
  type AirAppSiteStateVO,
  airAppSiteDomainIssueSchema,
} from "busabase-contract/domains/airapp/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider, type CoreLocale } from "../../../i18n";
import { coreMessagesByLocale } from "../../../i18n/catalog";
import { SubmitPermissionProvider } from "../../dashboard/components/split-submit-button";
import { AirAppSiteGoLive, AirAppSiteSettings } from "./AirAppSiteControls";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const siteState = (overrides: Partial<AirAppSiteStateVO> = {}): AirAppSiteStateVO => ({
  engine: "available",
  address: "https://default.sites.test",
  publication: "live",
  isPublic: true,
  previewUrl: "/api/airapp-preview/node/",
  previewVersion: "v1",
  liveVersion: "v1",
  currentVersion: "v1",
  previewStale: false,
  previewDeployedAt: null,
  liveDeployedAt: null,
  blockers: [],
  ...overrides,
});

const binding = (
  overrides: Partial<AirAppSiteDomainBindingVO> = {},
): AirAppSiteDomainBindingVO => ({
  hostname: "shop.company.com",
  url: "https://shop.company.com",
  status: "pending",
  hostnameStatus: "pending",
  sslStatus: "pending_validation",
  dnsRecords: [
    { type: "CNAME", name: overrides.hostname ?? "shop.company.com", value: "site-dns.sites.test" },
  ],
  errors: [],
  issues: [],
  isPrimary: false,
  redirectsTo: null,
  ...overrides,
});

const domainsState = (
  bindings: AirAppSiteDomainBindingVO[] = [],
  available = true,
): AirAppSiteDomainsVO => ({
  available,
  cnameTarget: "site-dns.sites.test",
  bindings,
  primaryHostname: bindings.find((item) => item.isPrimary)?.hostname ?? null,
  primarySupported: true,
});

const clients: QueryClient[] = [];

const renderSettings = ({
  domains = domainsState(),
  state = siteState(),
  locale = "en",
  withToolbar = false,
  domainError,
  enabled = true,
  permission = "manage",
}: {
  domains?: AirAppSiteDomainsVO;
  state?: AirAppSiteStateVO;
  locale?: CoreLocale;
  withToolbar?: boolean;
  domainError?: Error;
  enabled?: boolean;
  permission?: ApiKeyPermissionLevel;
} = {}) => {
  const read = vi.fn().mockResolvedValue(domains);
  if (domainError) read.mockRejectedValue(domainError);
  const bind = vi.fn().mockResolvedValue(domainsState([binding()]));
  const unbind = vi.fn().mockResolvedValue(domainsState());
  const setPrimary = vi.fn().mockResolvedValue(domains);
  const readSite = vi.fn().mockResolvedValue(state);
  const goLive = vi.fn().mockResolvedValue({ outcome: "ok", state });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(queryClient);
  const orpc = {
    airapps: {
      siteState: {
        queryOptions: () => ({
          queryKey: ["airapps", "siteState", "node"],
          queryFn: readSite,
        }),
      },
      siteAddress: {
        queryOptions: () => ({
          queryKey: ["site-address"],
          queryFn: async () => ({ available: false, suffix: null, slug: null }),
        }),
      },
      siteDomains: {
        queryOptions: () => ({
          queryKey: ["airapps", "siteDomains", "node"],
          queryFn: read,
        }),
      },
      siteBindDomain: { call: bind },
      siteUnbindDomain: { call: unbind },
      siteSetPrimaryDomain: { call: setPrimary },
      siteRepublish: { call: vi.fn().mockResolvedValue({}) },
      siteUnpublish: { call: vi.fn().mockResolvedValue({}) },
      siteGoLive: { call: goLive },
      siteReleases: { queryOptions: () => ({ queryKey: ["airapps", "siteReleases", "node"] }) },
    },
  } as unknown as BusabaseQueryUtils;
  const tree = (active: boolean) => (
    <CoreI18nProvider locale={locale}>
      <QueryClientProvider client={queryClient}>
        <SubmitPermissionProvider permissionLevel={permission}>
          {withToolbar ? (
            <AirAppSiteGoLive filesRevision="v1" nodeId="node" orpc={orpc} runStatus="idle" />
          ) : null}
          <AirAppSiteSettings enabled={active} nodeId="node" orpc={orpc} />
        </SubmitPermissionProvider>
      </QueryClientProvider>
    </CoreI18nProvider>
  );
  const view = render(tree(enabled));
  return {
    read,
    readSite,
    goLive,
    bind,
    unbind,
    setPrimary,
    queryClient,
    rerenderEnabled: (active: boolean) => view.rerender(tree(active)),
  };
};

const toolbarAddress = () =>
  document.querySelector<HTMLAnchorElement>("[data-airapp-site-open]")?.getAttribute("href");

const submitHostname = (value: string) => {
  const input = screen.getByRole("textbox", { name: "Domain name" });
  fireEvent.change(input, { target: { value } });
  const form = input.closest("form");
  if (!form) throw new Error("Domain input must submit through a native form");
  fireEvent.submit(form);
  return input as HTMLInputElement;
};

afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  vi.restoreAllMocks();
});

describe("website custom domain setup guide", () => {
  const guide = () => document.querySelector<HTMLElement>("[data-airapp-site-domain-guide]");
  const toggle = (name = "How to set up DNS") => screen.findByRole("button", { name });
  const mockClipboard = () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    return writeText;
  };

  it("keeps the guide to one closed toggle line before any domain is added", async () => {
    renderSettings();
    const button = await toggle();
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    const controlled = document.getElementById(button.getAttribute("aria-controls") ?? "");
    expect(controlled).toBe(guide());
    expect(guide()?.hidden).toBe(true);
    expect(screen.queryByRole("button", { name: "Copy DNS value site-dns.sites.test" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Read the setup guide" })).toBeNull();
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(screen.queryByText(coreMessagesByLocale.en.airapp.site.domains.empty)).toBeNull();
    expect(screen.getByRole("textbox", { name: "Domain name" })).toBeTruthy();
  });

  it("opens the exact CNAME record on click, copies it, and folds away again", async () => {
    const writeText = mockClipboard();
    renderSettings();
    const button = await toggle();
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(guide()?.hidden).toBe(false);
    const steps = guide()?.querySelectorAll("ol > li");
    expect(steps?.length).toBe(3);
    expect(steps?.[0]?.textContent).toContain("click “Add domain”");
    expect(steps?.[2]?.textContent).toContain("“Check again”");
    expect(steps?.[2]?.textContent).toContain("automatically verifies the hostname");
    expect(guide()?.querySelector("[data-airapp-site-domain-guide-record]")?.textContent).toContain(
      "CNAME",
    );
    expect(guide()?.querySelector("[data-airapp-site-domain-guide-target]")?.textContent).toBe(
      "site-dns.sites.test",
    );
    expect(guide()?.textContent).toContain("CNAME flattening");

    fireEvent.click(screen.getByRole("button", { name: "Copy DNS value site-dns.sites.test" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith("site-dns.sites.test"));

    const link = screen.getByRole("link", { name: "Read the setup guide" });
    expect(link.getAttribute("href")).toBe(
      "https://busabase.com/docs/airapp-websites#custom-domains",
    );
    expect(link.getAttribute("target")).toBe("_blank");

    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(guide()?.hidden).toBe(true);
    expect(screen.queryByRole("button", { name: "Copy DNS value site-dns.sites.test" })).toBeNull();
  });

  it("is reachable and operable from the keyboard as a native button", async () => {
    renderSettings();
    const button = await toggle();
    button.focus();
    expect(document.activeElement).toBe(button);
    // jsdom does not synthesize a native button's Enter/Space activation; browsers
    // turn both into this click, which the real-browser check exercises by key.
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(button);
  });

  it("lets an unpublished site prepare DNS while adding stays gated", async () => {
    renderSettings({
      state: siteState({ liveVersion: null, publication: "not-live", isPublic: false }),
    });
    fireEvent.click(await toggle());
    expect(guide()?.textContent).toContain("site-dns.sites.test");
    expect(screen.getByRole("textbox", { name: "Domain name" })).toHaveProperty("disabled", true);
    expect(screen.getByText("Go live first, then add your domain.")).toBeTruthy();
  });

  it("replaces the toggle with the domain's own records once one is added", async () => {
    renderSettings();
    fireEvent.click(await toggle());
    submitHostname("shop.company.com");
    await screen.findByText("Setup pending");
    expect(screen.queryByRole("button", { name: "How to set up DNS" })).toBeNull();
    expect(guide()).toBeNull();
    expect(screen.getAllByText("site-dns.sites.test").length).toBe(1);
    expect(document.querySelector("[data-airapp-site-domain-name-hint]")?.textContent).toBe(
      coreMessagesByLocale.en.airapp.site.domains.recordNameHint,
    );
    expect(screen.getByRole("link", { name: "Read the setup guide" })).toBeTruthy();
  });

  it("comes back closed after the last domain is removed", async () => {
    const { unbind } = renderSettings();
    fireEvent.click(await toggle());
    submitHostname("shop.company.com");
    await screen.findByText("Setup pending");
    fireEvent.click(screen.getByRole("button", { name: "Remove shop.company.com" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove domain" }));
    await waitFor(() => expect(unbind).toHaveBeenCalledOnce());
    const button = await toggle();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(guide()?.hidden).toBe(true);
  });

  it.each([
    ["a lapsed plan", { state: siteState({ engine: "locked" }) }],
    ["a missing CNAME target", { domains: { ...domainsState(), cnameTarget: null } }],
  ])("shows neither toggle nor guide on %s", async (_reason, options) => {
    renderSettings(options);
    await screen.findByText(coreMessagesByLocale.en.airapp.site.domains.empty);
    expect(screen.queryByRole("button", { name: "How to set up DNS" })).toBeNull();
    expect(guide()).toBeNull();
  });

  it("links the localized guide and names the localized buttons", async () => {
    renderSettings({ locale: "zh-CN" });
    const button = await toggle("怎么配置 DNS？");
    expect(guide()?.hidden).toBe(true);
    fireEvent.click(button);
    expect(guide()?.textContent).toContain("点「添加域名」");
    expect(guide()?.textContent).toContain("点「重新检查」");
    expect(screen.getByRole("link", { name: "查看配置说明" }).getAttribute("href")).toBe(
      "https://busabase.com/zh-CN/docs/airapp-websites#custom-domains",
    );
  });

  it("links the English guide for a language without its own page", async () => {
    renderSettings({ locale: "de" });
    fireEvent.click(await toggle("So richtest du DNS ein"));
    expect(
      screen.getByRole("link", { name: "Einrichtungsanleitung öffnen" }).getAttribute("href"),
    ).toBe("https://busabase.com/docs/airapp-websites#custom-domains");
  });
});

describe("website custom domain settings", () => {
  it("refreshes domain settings on activation while retaining the typed hostname when inactive", async () => {
    const { read, readSite, rerenderEnabled, queryClient } = renderSettings({ enabled: false });
    expect(readSite).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    rerenderEnabled(true);
    const input = await screen.findByRole("textbox", { name: "Domain name" });
    fireEvent.change(input, { target: { value: "draft.company.com" } });
    rerenderEnabled(false);
    const inactive = read.mock.calls.length;
    await queryClient.invalidateQueries({ queryKey: ["airapps", "siteDomains", "node"] });
    expect(read).toHaveBeenCalledTimes(inactive);
    expect(screen.getByRole("textbox", { name: "Domain name" })).toBe(input);
    expect(input).toHaveProperty("value", "draft.company.com");
    rerenderEnabled(true);
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(inactive));
    expect(input).toHaveProperty("value", "draft.company.com");
  });

  it("invalidates a retained release history after publishing from the Site-engine toolbar", async () => {
    const { goLive, queryClient } = renderSettings({
      withToolbar: true,
      state: siteState({ previewVersion: "v2", currentVersion: "v2" }),
    });
    queryClient.setQueryData(["airapps", "siteReleases", "node"], { history: [] });
    const action = await screen.findByRole("button", { name: "Publish update" });
    fireEvent.click(action);
    await waitFor(() => expect(goLive).toHaveBeenCalledExactlyOnceWith({ nodeId: "node" }));
    await waitFor(() =>
      expect(queryClient.getQueryState(["airapps", "siteReleases", "node"])?.isInvalidated).toBe(
        true,
      ),
    );
  });

  it("keeps connected setup records behind a native disclosure", async () => {
    renderSettings({
      domains: domainsState([
        binding({ status: "active", hostnameStatus: "active", sslStatus: "active" }),
      ]),
    });
    await screen.findByText("Connected");
    const details = document.querySelector<HTMLDetailsElement>("[data-airapp-site-domain-setup]");
    expect(details).toBeTruthy();
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toBe(
      coreMessagesByLocale.en.nodeDetail.details,
    );
    expect(details?.querySelector("[data-airapp-site-dns-record]")?.textContent).toContain(
      "site-dns.sites.test",
    );
    expect(
      screen.getByRole("button", { name: "Copy DNS value site-dns.sites.test" }).closest("details"),
    ).toBe(details);
    expect(screen.getByRole("link", { name: "https://default.sites.test" })).toBeTruthy();
  });

  it("validates without losing the draft, then submits the normalized hostname through the form", async () => {
    const { bind } = renderSettings();
    await screen.findByRole("textbox", { name: "Domain name" });
    const input = submitHostname("https://shop.company.com/path");
    expect(screen.getByRole("alert").textContent).toContain("without a scheme");
    expect(input.value).toBe("https://shop.company.com/path");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(bind).not.toHaveBeenCalled();

    submitHostname(" SHOP.Company.com ");
    await screen.findByText("Setup pending");
    expect(bind).toHaveBeenCalledExactlyOnceWith({
      nodeId: "node",
      hostname: "shop.company.com",
    });
    expect(input.value).toBe("");
    expect(screen.getByText("site-dns.sites.test")).toBeTruthy();
    expect(
      screen.getByText(coreMessagesByLocale.en.airapp.site.domains.dnsInstructions).textContent,
    ).toContain("Cloudflare proxying is supported");
    expect(screen.getByRole("link", { name: "https://default.sites.test" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "shop.company.com" })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
  });

  it("keeps the typed hostname and existing DNS instructions after a bind conflict", async () => {
    const { bind } = renderSettings({ domains: domainsState([binding()]) });
    bind.mockRejectedValueOnce(new Error("This domain belongs to another website."));
    await screen.findByText("Setup pending");
    const input = submitHostname("other.company.com");
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "This domain belongs to another website.",
    );
    expect(input.value).toBe("other.company.com");
    expect(screen.getByText("site-dns.sites.test")).toBeTruthy();

    fireEvent.change(input, { target: { value: "correct.company.com" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps all bindings and the default address on a failed check, then shows fresh verified state on retry", async () => {
    const pending = binding();
    const { read } = renderSettings({
      domains: domainsState([pending, binding({ hostname: "docs.company.com" })]),
    });
    await screen.findAllByText("Setup pending");
    expect(document.querySelectorAll("[data-airapp-site-domain]").length).toBe(2);
    read.mockRejectedValueOnce(new Error("Provider temporarily unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Provider temporarily unavailable")).toBeTruthy();
    expect(document.querySelectorAll("[data-airapp-site-domain]").length).toBe(2);
    expect(screen.getByRole("link", { name: "https://default.sites.test" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Public" })).toBeTruthy();

    read.mockResolvedValueOnce(
      domainsState([binding({ status: "active", hostnameStatus: "active", sslStatus: "active" })]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("link", { name: "shop.company.com" })).toHaveProperty(
      "href",
      "https://shop.company.com/",
    );
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.queryByText("Provider temporarily unavailable")).toBeNull();
  });

  it("distinguishes HTTPS preparation from connected and copies exact long validation values", async () => {
    const longValue = `${"verification-token".repeat(15)}.certificate.example`;
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    renderSettings({
      domains: domainsState([
        binding({
          hostnameStatus: "active",
          sslStatus: "pending_validation",
          dnsRecords: [{ type: "TXT", name: "_acme-challenge.shop.company.com", value: longValue }],
        }),
      ]),
    });
    await screen.findByText(coreMessagesByLocale.en.airapp.site.domains.pendingHttpsHint);
    expect(screen.queryByText("Connected")).toBeNull();
    expect(screen.queryByRole("button", { name: `Copy DNS value ${longValue}` })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Advanced verification" }));
    const value = screen.getByText(longValue);
    expect(value.className).toContain("break-all");
    fireEvent.click(screen.getByRole("button", { name: `Copy DNS value ${longValue}` }));
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(longValue));
    await waitFor(() => expect(screen.getAllByText("Copied").length).toBeGreaterThan(0));
  });

  it("offers manual copying when the clipboard is unavailable", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });
    renderSettings({ domains: domainsState([binding()]) });
    const copy = await screen.findByRole("button", {
      name: "Copy DNS value site-dns.sites.test",
    });
    fireEvent.click(copy);
    expect(
      await screen.findByText("Couldn't copy. Select the value and copy it manually."),
    ).toBeTruthy();
    expect(screen.getByText("site-dns.sites.test").className).toContain("select-all");
  });

  it("describes HTTP challenges as a served URL and response, separately from DNS records", async () => {
    const verificationUrl = "http://shop.company.com/.well-known/verification/token";
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    renderSettings({
      domains: domainsState([
        binding({
          dnsRecords: [{ type: "HTTP", name: verificationUrl, value: "verification-body" }],
        }),
      ]),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Advanced verification" }));
    expect(screen.getByText("Verification URL")).toBeTruthy();
    expect(screen.getByText("Response body")).toBeTruthy();
    expect(
      screen.getByText(
        "For HTTP verification, serve the response body below at this URL, then check again.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(coreMessagesByLocale.en.airapp.site.domains.dnsInstructions),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy DNS value site-dns.sites.test" })).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: `Copy verification URL ${verificationUrl}` }),
    );
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(verificationUrl));
  });

  it.each([
    ["a lapsed plan", siteState({ engine: "locked" })],
    [
      "an unpublished site",
      siteState({ liveVersion: null, publication: "not-live", isPublic: false }),
    ],
  ])("blocks binding on %s but keeps confirmed removal available", async (_reason, state) => {
    const { unbind } = renderSettings({ state, domains: domainsState([binding()]) });
    const input = await screen.findByRole("textbox", { name: "Domain name" });
    expect(input).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Add domain" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "Remove shop.company.com" }));
    expect(unbind).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Remove domain" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove shop.company.com" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove domain" }));
    await waitFor(() =>
      expect(unbind).toHaveBeenCalledExactlyOnceWith({
        nodeId: "node",
        hostname: "shop.company.com",
      }),
    );
    await waitFor(() =>
      expect(document.querySelectorAll("[data-airapp-site-domain]").length).toBe(0),
    );
    expect(screen.getByText("https://default.sites.test")).toBeTruthy();
  });

  it("blocks adding after CNAME configuration is lost while preserving checks and confirmed removal", async () => {
    const { bind, unbind } = renderSettings({
      domains: { ...domainsState([binding()]), cnameTarget: null },
    });
    unbind.mockResolvedValueOnce({ ...domainsState([], false), cnameTarget: null });
    const input = await screen.findByRole("textbox", { name: "Domain name" });
    expect(input).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Add domain" })).toHaveProperty("disabled", true);
    expect(
      screen.getByText(
        "Custom domains are not configured on this deployment. Ask an administrator.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check again" })).toHaveProperty("disabled", false);
    const form = input.closest("form");
    if (!form) throw new Error("Domain input must submit through a native form");
    fireEvent.submit(form);
    expect(bind).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Remove shop.company.com" }));
    expect(unbind).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove domain" }));
    await waitFor(() =>
      expect(unbind).toHaveBeenCalledExactlyOnceWith({
        nodeId: "node",
        hostname: "shop.company.com",
      }),
    );
    await waitFor(() =>
      expect(document.querySelectorAll("[data-airapp-site-domain]").length).toBe(0),
    );
    expect(screen.getByRole("link", { name: "https://default.sites.test" })).toBeTruthy();
  });

  it("keeps removal confirmation and the binding visible after a provider failure", async () => {
    const { unbind } = renderSettings({ domains: domainsState([binding()]) });
    unbind.mockRejectedValueOnce(new Error("Could not remove domain. Try again."));
    await screen.findByText("Setup pending");
    fireEvent.click(screen.getByRole("button", { name: "Remove shop.company.com" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove domain" }));
    expect(await screen.findByText("Could not remove domain. Try again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove domain" })).toHaveProperty("disabled", false);
    expect(document.querySelectorAll("[data-airapp-site-domain]").length).toBe(1);
  });

  it("explains unavailable configuration without hiding the existing website controls", async () => {
    renderSettings({ domains: domainsState([], false) });
    expect(
      await screen.findByText(
        "Custom domains are not configured on this deployment. Ask an administrator.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Domain name" })).toBeNull();
    expect(screen.getByRole("link", { name: "https://default.sites.test" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Public" })).toBeTruthy();
  });

  it("words the server's own findings in the viewer's language and keeps provider text as written", async () => {
    renderSettings({
      domains: domainsState([
        binding({ issues: ["route-unverified"], errors: ["Certificate blocked by CAA"] }),
      ]),
      locale: "zh-CN",
    });
    expect(await screen.findByText("等待完成配置")).toBeTruthy();
    const issue = document.querySelector('[data-airapp-site-domain-issue="route-unverified"]');
    expect(issue?.textContent).toBe(
      coreMessagesByLocale["zh-CN"].airapp.site.domains.issues["route-unverified"],
    );
    expect(screen.getByText("Certificate blocked by CAA")).toBeTruthy();
    expect(document.body.textContent).not.toContain("route-unverified");
    expect(document.body.textContent).not.toContain("Could not verify");
  });

  it("shows a failed check as the finding itself, not the generic hint", async () => {
    renderSettings({
      domains: domainsState([binding({ status: "error", issues: ["check-failed"] })]),
      locale: "zh-CN",
    });
    const copy = coreMessagesByLocale["zh-CN"].airapp.site.domains;
    expect(await screen.findByText(copy.issues["check-failed"])).toBeTruthy();
    expect(screen.getByText(copy.issues["check-failed"]).closest("ul")?.className).toContain(
      "text-destructive",
    );
    expect(screen.queryByText(copy.errorHint)).toBeNull();
  });

  it("uses the active locale for the complete hostname form and removal flow", async () => {
    renderSettings({ domains: domainsState([binding()]), locale: "zh-CN" });
    expect(await screen.findByRole("textbox", { name: "域名" })).toBeTruthy();
    expect(screen.getByText("等待完成配置")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "移除 shop.company.com" }));
    expect(screen.getByRole("button", { name: "移除域名" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "取消" })).toBeTruthy();
  });
});

describe("website toolbar address", () => {
  it("opens the first active custom domain and skips pending and failed bindings", async () => {
    renderSettings({
      withToolbar: true,
      domains: domainsState([
        binding({ hostname: "a.company.com", url: "https://a.company.com" }),
        binding({
          hostname: "b.company.com",
          url: "https://b.company.com",
          status: "error",
          errors: ["Ownership verification failed"],
        }),
        binding({
          hostname: "c.company.com",
          url: "https://c.company.com",
          status: "active",
          hostnameStatus: "active",
          sslStatus: "active",
        }),
        binding({
          hostname: "d.company.com",
          url: "https://d.company.com",
          status: "active",
          hostnameStatus: "active",
          sslStatus: "active",
        }),
      ]),
    });
    await waitFor(() => expect(toolbarAddress()).toBe("https://c.company.com"));
    expect(document.querySelector("[data-airapp-site-open]")?.getAttribute("aria-label")).toBe(
      "https://c.company.com",
    );
    expect(screen.getByRole("link", { name: "https://default.sites.test" })).toBeTruthy();
  });

  it.each([
    ["no custom domains", domainsState()],
    ["pending DNS", domainsState([binding()])],
    [
      "pending HTTPS",
      domainsState([binding({ hostnameStatus: "active", sslStatus: "pending_validation" })]),
    ],
    ["provider errors", domainsState([binding({ status: "error" })])],
    ["unavailable custom domains", domainsState([], false)],
  ])("keeps the generated address for %s", async (_name, domains) => {
    renderSettings({ withToolbar: true, domains });
    await screen.findByRole("button", { name: "Check again" });
    await waitFor(() => expect(toolbarAddress()).toBe("https://default.sites.test"));
  });

  it("keeps the generated address when the domain query fails", async () => {
    renderSettings({
      withToolbar: true,
      domainError: new Error("Could not load custom domains"),
    });
    await screen.findByText("Could not load custom domains");
    expect(toolbarAddress()).toBe("https://default.sites.test");
    expect(screen.getByRole("switch", { name: "Public" })).toBeTruthy();
  });

  it("falls back after a failed check with stale active data and restores the domain on retry", async () => {
    const active = binding({
      status: "active",
      hostnameStatus: "active",
      sslStatus: "active",
    });
    const { read } = renderSettings({
      withToolbar: true,
      domains: domainsState([active]),
    });
    await waitFor(() => expect(toolbarAddress()).toBe("https://shop.company.com"));
    read.mockRejectedValueOnce(new Error("Provider temporarily unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByText("Provider temporarily unavailable");
    expect(document.querySelectorAll("[data-airapp-site-domain]").length).toBe(1);
    expect(toolbarAddress()).toBe("https://default.sites.test");

    read.mockResolvedValueOnce(domainsState([active]));
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(toolbarAddress()).toBe("https://shop.company.com"));
  });

  it("updates immediately from bind and removal results through the shared query cache", async () => {
    const { bind, unbind, read } = renderSettings({ withToolbar: true });
    await screen.findByRole("textbox", { name: "Domain name" });
    await waitFor(() => expect(toolbarAddress()).toBe("https://default.sites.test"));
    const readsBeforeMutations = read.mock.calls.length;
    bind.mockResolvedValueOnce(
      domainsState([binding({ status: "active", hostnameStatus: "active", sslStatus: "active" })]),
    );
    submitHostname("shop.company.com");
    await waitFor(() => expect(toolbarAddress()).toBe("https://shop.company.com"));

    fireEvent.click(screen.getByRole("button", { name: "Remove shop.company.com" }));
    expect(unbind).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove domain" }));
    await waitFor(() => expect(toolbarAddress()).toBe("https://default.sites.test"));
    expect(read).toHaveBeenCalledTimes(readsBeforeMutations);
  });

  it("uses the newly active domain after checking DNS setup", async () => {
    const { read } = renderSettings({
      withToolbar: true,
      domains: domainsState([binding()]),
    });
    await screen.findByText("Setup pending");
    expect(toolbarAddress()).toBe("https://default.sites.test");
    read.mockResolvedValueOnce(
      domainsState([binding({ status: "active", hostnameStatus: "active", sslStatus: "active" })]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(toolbarAddress()).toBe("https://shop.company.com"));
  });

  it("does not fetch domains or show website controls for other engines", async () => {
    const { read, queryClient } = renderSettings({
      withToolbar: true,
      state: siteState({ engine: "not-offered", address: null }),
    });
    await waitFor(() =>
      expect(queryClient.getQueryState(["airapps", "siteState", "node"])?.status).toBe("success"),
    );
    expect(read).not.toHaveBeenCalled();
    expect(toolbarAddress()).toBeUndefined();
    expect(screen.queryByRole("button", { name: "Go live" })).toBeNull();
  });
});

describe("CNAME-first domain verification", () => {
  const records: AirAppSiteDomainBindingVO["dnsRecords"] = [
    { type: "CNAME", name: "a.baidu.com", value: "site-dns.busabase.app" },
    { type: "TXT", name: "_cf-custom-hostname.a.baidu.com", value: "ownership-token" },
    { type: "TXT", name: "_acme-challenge.a.baidu.com", value: "certificate-token" },
    {
      type: "HTTP",
      name: "http://a.baidu.com/.well-known/cf-custom-hostname-challenge/ownership",
      value: "ownership-http-body",
    },
    {
      type: "HTTP",
      name: "http://a.baidu.com/.well-known/pki-validation/certificate",
      value: "certificate-http-body",
    },
    { type: "CNAME", name: "_acme-challenge.a.baidu.com", value: "certificate.validation.example" },
  ];
  const rowFor = (hostname: string) => {
    const row = Array.from(
      document.querySelectorAll<HTMLElement>("[data-airapp-site-domain]"),
    ).find((item) => item.dataset.airappSiteDomain === hostname);
    if (!row) throw new Error(`Missing domain ${hostname}`);
    return row;
  };
  const clipboard = () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    return writeText;
  };

  it("shows only the routing CNAME by default and reveals every exact ownership/certificate record on request", async () => {
    const writeText = clipboard();
    const data = {
      ...domainsState([
        binding({ hostname: "a.baidu.com", url: "https://a.baidu.com", dnsRecords: records }),
      ]),
      cnameTarget: "site-dns.busabase.app",
    };
    const { queryClient } = renderSettings({ domains: data });
    await screen.findByText("Setup pending");
    const row = rowFor("a.baidu.com");
    const routing = row.querySelector("[data-airapp-site-domain-routing]") as HTMLElement;
    expect(routing.querySelectorAll("[data-airapp-site-dns-record]")).toHaveLength(1);
    expect(
      routing
        .querySelector("[data-airapp-site-dns-record]")
        ?.getAttribute("data-airapp-site-dns-record"),
    ).toBe("CNAME");
    expect(routing.textContent).toContain("a.baidu.com");
    expect(routing.textContent).toContain("site-dns.busabase.app");
    const toggle = within(row).getByRole("button", { name: "Advanced verification" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    for (const record of records.slice(1)) {
      expect(
        within(row).queryByRole("button", {
          name:
            record.type === "HTTP"
              ? `Copy verification response ${record.value}`
              : `Copy DNS value ${record.value}`,
        }),
      ).toBeNull();
    }
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const advanced = row.querySelector("[data-airapp-site-domain-advanced]") as HTMLElement;
    expect(advanced.querySelectorAll("[data-airapp-site-dns-record]")).toHaveLength(5);
    expect(advanced.textContent).toContain("migration or verification before switching traffic");
    for (const record of records) {
      const entry = Array.from(
        row.querySelectorAll<HTMLElement>("[data-airapp-site-dns-record]"),
      ).find(
        (item) =>
          item.getAttribute("data-airapp-site-dns-record") === record.type &&
          item.textContent?.includes(record.name) &&
          item.textContent.includes(record.value),
      );
      if (!entry) throw new Error(`Missing ${record.type} record ${record.name}`);
      fireEvent.click(
        within(entry).getByRole("button", {
          name:
            record.type === "HTTP"
              ? `Copy verification URL ${record.name}`
              : `Copy DNS name ${record.name}`,
        }),
      );
      fireEvent.click(
        within(entry).getByRole("button", {
          name:
            record.type === "HTTP"
              ? `Copy verification response ${record.value}`
              : `Copy DNS value ${record.value}`,
        }),
      );
    }
    await waitFor(() =>
      expect(writeText.mock.calls.map(([value]) => value)).toEqual(
        records.flatMap((record) => [record.name, record.value]),
      ),
    );
    expect(queryClient.getQueryData(["airapps", "siteDomains", "node"])).toEqual(data);
    expect(
      row
        .querySelector("[data-airapp-site-domain-status]")
        ?.getAttribute("data-airapp-site-domain-status"),
    ).toBe("pending");
    expect(within(row).queryByRole("link", { name: "a.baidu.com" })).toBeNull();
  });

  it("does not offer advanced verification when only the routing CNAME is present", async () => {
    renderSettings({ domains: domainsState([binding()]) });
    await screen.findByText("Setup pending");
    expect(screen.queryByRole("button", { name: "Advanced verification" })).toBeNull();
    expect(document.querySelectorAll("[data-airapp-site-dns-record]")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Copy DNS value site-dns.sites.test" })).toBeTruthy();
  });

  it("keeps advanced disclosures isolated per hostname and replaces challenge values on recheck without losing provider state", async () => {
    const make = (hostname: string, token: string) =>
      binding({
        hostname,
        url: `https://${hostname}`,
        dnsRecords: [
          { type: "CNAME", name: hostname, value: "site-dns.sites.test" },
          { type: "TXT", name: `_acme-challenge.${hostname}`, value: token },
        ],
      });
    const data = domainsState([
      make("a.company.com", "old-token-a"),
      make("b.company.com", "token-b"),
    ]);
    const { read, queryClient } = renderSettings({ domains: data });
    await screen.findAllByText("Setup pending");
    const a = rowFor("a.company.com"),
      b = rowFor("b.company.com");
    const aToggle = within(a).getByRole("button", { name: "Advanced verification" });
    const bToggle = within(b).getByRole("button", { name: "Advanced verification" });
    fireEvent.click(aToggle);
    expect(aToggle.getAttribute("aria-expanded")).toBe("true");
    expect(bToggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(b).queryByRole("button", { name: "Copy DNS value token-b" })).toBeNull();
    const fresh = domainsState([
      {
        ...make("a.company.com", "new-token-a"),
        status: "error",
        hostnameStatus: "pending",
        sslStatus: "pending_validation",
        errors: ["Provider still requires verification"],
        issues: ["route-unverified"],
      },
      make("b.company.com", "token-b"),
    ]);
    read.mockResolvedValueOnce(fresh);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await within(a).findByRole("button", { name: "Copy DNS value new-token-a" });
    expect(within(a).queryByRole("button", { name: "Copy DNS value old-token-a" })).toBeNull();
    expect(aToggle.getAttribute("aria-expanded")).toBe("true");
    expect(bToggle.getAttribute("aria-expanded")).toBe("false");
    expect(
      a
        .querySelector("[data-airapp-site-domain-status]")
        ?.getAttribute("data-airapp-site-domain-status"),
    ).toBe("error");
    fireEvent.click(aToggle);
    expect(within(a).getByText("Provider still requires verification")).toBeTruthy();
    expect(a.querySelector("[data-airapp-site-domain-issue=route-unverified]")).not.toBeNull();
    expect(queryClient.getQueryData(["airapps", "siteDomains", "node"])).toEqual(fresh);
  });
});

describe("primary custom domain", () => {
  const active = { status: "active" as const, hostnameStatus: "active", sslStatus: "active" };
  const apex = binding({
    ...active,
    hostname: "company.com",
    url: "https://company.com",
    isPrimary: true,
  });
  const www = binding({
    ...active,
    hostname: "www.company.com",
    url: "https://www.company.com",
    redirectsTo: "company.com",
  });
  const row = (hostname: string) => {
    const element = document.querySelector<HTMLElement>(`[data-airapp-site-domain="${hostname}"]`);
    if (!element) throw new Error(`no row for ${hostname}`);
    return element;
  };

  it("badges the primary and says where every other domain redirects", async () => {
    renderSettings({ domains: domainsState([apex, www]) });
    await screen.findByText("Primary");
    expect(row("company.com").querySelector("[data-airapp-site-domain-primary]")).not.toBeNull();
    expect(row("company.com").textContent).not.toContain("Redirects to");
    expect(
      screen.queryByRole("button", { name: "Make company.com the primary domain" }),
    ).toBeNull();
    expect(row("www.company.com").textContent).toContain("Redirects to company.com");
    expect(
      screen.getByRole("button", { name: "Make www.company.com the primary domain" }),
    ).toBeTruthy();
  });

  it("makes another domain primary and shows the host's answer", async () => {
    const { setPrimary } = renderSettings({ domains: domainsState([apex, www]) });
    setPrimary.mockResolvedValueOnce(
      domainsState([
        { ...apex, isPrimary: false, redirectsTo: "www.company.com" },
        { ...www, isPrimary: true, redirectsTo: null },
      ]),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Make www.company.com the primary domain" }),
    );
    await waitFor(() =>
      expect(setPrimary).toHaveBeenCalledExactlyOnceWith({
        nodeId: "node",
        hostname: "www.company.com",
      }),
    );
    await waitFor(() =>
      expect(row("company.com").textContent).toContain("Redirects to www.company.com"),
    );
    expect(
      row("www.company.com").querySelector("[data-airapp-site-domain-primary]"),
    ).not.toBeNull();
  });

  it("shows why making a domain primary failed, on that domain", async () => {
    const { setPrimary } = renderSettings({ domains: domainsState([apex, www]) });
    setPrimary.mockRejectedValueOnce(new Error("Website host is busy"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Make www.company.com the primary domain" }),
    );
    await waitFor(() =>
      expect(row("www.company.com").querySelector("[role=alert]")?.textContent).toBe(
        "Website host is busy",
      ),
    );
  });

  it("shows no primary controls when the website host predates them", async () => {
    renderSettings({
      domains: { ...domainsState([apex, www]), primarySupported: false },
    });
    await screen.findByRole("link", { name: "company.com" });
    expect(screen.queryByText("Primary")).toBeNull();
    expect(screen.queryByText(/Redirects to/)).toBeNull();
    expect(screen.queryByRole("button", { name: /primary domain/ })).toBeNull();
  });

  it("suggests the www or root counterpart once, and binds it", async () => {
    const { bind } = renderSettings({ domains: domainsState([apex]) });
    const suggestion = await screen.findByRole("button", { name: "Add www.company.com" });
    // Once, under the list, not inside the domain's own setup steps.
    expect(row("company.com").textContent).not.toContain("Visitors often type");
    expect(screen.getByText("Visitors often type www.company.com too.")).toBeTruthy();
    fireEvent.click(suggestion);
    await waitFor(() =>
      expect(bind).toHaveBeenCalledExactlyOnceWith({ nodeId: "node", hostname: "www.company.com" }),
    );
  });

  it("suggests the root for www, and nothing for subdomains or a complete pair", async () => {
    renderSettings({
      domains: domainsState([
        { ...www, redirectsTo: null, isPrimary: true },
        binding({ ...active, hostname: "shop.company.com" }),
      ]),
    });
    await screen.findByRole("button", { name: "Add company.com" });
    expect(document.querySelectorAll("[data-airapp-site-domain-suggestion]")).toHaveLength(1);
    cleanup();
    renderSettings({ domains: domainsState([apex, www]) });
    await screen.findByText("Primary");
    expect(document.querySelector("[data-airapp-site-domain-suggestion]")).toBeNull();
  });

  it("does not suggest a counterpart when nothing can be added", async () => {
    renderSettings({
      domains: domainsState([apex]),
      state: siteState({ engine: "locked" }),
    });
    await screen.findByRole("link", { name: "company.com" });
    expect(document.querySelector("[data-airapp-site-domain-suggestion]")).toBeNull();
  });

  it("shows no primary badge while the site has a single domain", async () => {
    renderSettings({ domains: domainsState([apex]) });
    await screen.findByRole("button", { name: "Add www.company.com" });
    expect(screen.queryByText("Primary")).toBeNull();
  });
});

describe("adding or choosing a domain needs manage", () => {
  const note = coreMessagesByLocale.en.airapp.site.publish.ownerOrAdminRequired;
  const active = { status: "active" as const, hostnameStatus: "active", sslStatus: "active" };
  const apex = binding({
    ...active,
    hostname: "company.com",
    url: "https://company.com",
    isPrimary: true,
  });
  const www = binding({
    ...active,
    hostname: "shop.company.com",
    url: "https://shop.company.com",
    redirectsTo: "company.com",
  });

  it("lets a write-only member remove a domain but not add one or make one primary", async () => {
    const { bind, unbind, setPrimary } = renderSettings({
      domains: domainsState([apex, www]),
      permission: "write",
    });
    const input = await screen.findByRole<HTMLInputElement>("textbox", { name: "Domain name" });
    expect(input.disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add domain" }).disabled).toBe(
      true,
    );
    const hint = document.querySelector("[data-airapp-site-publish-manage-required]");
    expect(hint?.textContent).toBe(note);
    expect(hint?.id).toBe(input.getAttribute("aria-describedby"));
    const makePrimary = screen.getByRole<HTMLButtonElement>("button", {
      name: "Make shop.company.com the primary domain",
    });
    expect(makePrimary.disabled).toBe(true);
    // A counterpart suggestion would be one click from binding it.
    expect(document.querySelector("[data-airapp-site-domain-suggestion]")).toBeNull();
    fireEvent.click(makePrimary);
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    expect(setPrimary).not.toHaveBeenCalled();
    expect(bind).not.toHaveBeenCalled();

    const remove = screen.getByRole<HTMLButtonElement>("button", {
      name: "Remove shop.company.com",
    });
    expect(remove.disabled).toBe(false);
    fireEvent.click(remove);
    fireEvent.click(screen.getByRole("button", { name: "Remove domain" }));
    await waitFor(() =>
      expect(unbind).toHaveBeenCalledExactlyOnceWith({
        nodeId: "node",
        hostname: "shop.company.com",
      }),
    );
  });

  it("lets a manager add a domain and make one primary, with no note", async () => {
    const { bind, setPrimary } = renderSettings({
      domains: domainsState([apex, www]),
      permission: "manage",
    });
    const input = await screen.findByRole<HTMLInputElement>("textbox", { name: "Domain name" });
    expect(input.disabled).toBe(false);
    expect(document.querySelector("[data-airapp-site-publish-manage-required]")).toBeNull();
    expect(screen.queryByText(note)).toBeNull();
    expect(screen.getByText("Enter a hostname, without https:// or a path.")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Make shop.company.com the primary domain" }),
    );
    await waitFor(() =>
      expect(setPrimary).toHaveBeenCalledExactlyOnceWith({
        nodeId: "node",
        hostname: "shop.company.com",
      }),
    );
    submitHostname("blog.company.com");
    await waitFor(() =>
      expect(bind).toHaveBeenCalledExactlyOnceWith({
        nodeId: "node",
        hostname: "blog.company.com",
      }),
    );
  });
});

describe("custom domain translations", () => {
  it.each(Object.entries(coreMessagesByLocale))(
    "%s supplies every localized field and placeholder",
    (locale, messages) => {
      const english = coreMessagesByLocale.en.airapp.site.domains;
      const copy = messages.airapp.site.domains;
      expect(Object.keys(copy)).toEqual(Object.keys(english));
      const { issues, ...strings } = copy;
      for (const value of Object.values(strings)) {
        expect(value.length).toBeGreaterThan(0);
      }
      // Every finding the server can report has words in this language.
      expect(Object.keys(issues).sort()).toEqual([...airAppSiteDomainIssueSchema.options].sort());
      for (const [issue, value] of Object.entries(issues)) {
        expect(value.length).toBeGreaterThan(0);
        if (locale !== "en") {
          expect(value, issue).not.toBe(english.issues[issue as AirAppSiteDomainIssue]);
        }
      }
      if (locale !== "en") expect(copy.title).not.toBe(english.title);
      expect(copy.copyValue).toContain("{value}");
      expect(copy.copyName).toContain("{value}");
      expect(copy.removeLabel).toContain("{hostname}");
      expect(copy.removeConfirm).toContain("{hostname}");
      expect(copy.dnsInstructions).toContain("Cloudflare");
      expect(copy.dnsInstructions).toContain("DNS");
      expect(copy.guideStepAdd).toContain("{add}");
      expect(copy.guideStepCheck).toContain("{check}");
      expect(copy.guideStepDns).toContain("CNAME");
      expect(copy.guideRootDomain).toContain("company.com");
      expect(copy.guideNameHint).toContain("shop.company.com");
      expect(copy.recordNameHint).toContain("shop.company.com");
      expect(copy.redirectsTo).toContain("{hostname}");
      expect(copy.makePrimaryLabel).toContain("{hostname}");
      expect(copy.counterpartSuggestion).toContain("{hostname}");
      expect(copy.addCounterpart).toContain("{hostname}");
    },
  );
});
