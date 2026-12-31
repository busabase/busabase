// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ApiKeyPermissionLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type {
  AirAppSiteAddressCheckVO,
  AirAppSiteAddressVO,
  AirAppSiteStateVO,
} from "busabase-contract/domains/airapp/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider, type CoreLocale } from "../../../i18n";
import { SubmitPermissionProvider } from "../../dashboard/components/split-submit-button";
import { AirAppSiteAddress, siteSlugFromInput } from "./AirAppSiteAddress";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const siteState = (overrides: Partial<AirAppSiteStateVO> = {}): AirAppSiteStateVO => ({
  engine: "available",
  address: "https://site-x.busabase.app",
  publication: "live",
  isPublic: true,
  previewUrl: null,
  previewVersion: "v1",
  liveVersion: "v1",
  currentVersion: "v1",
  previewStale: false,
  previewDeployedAt: null,
  liveDeployedAt: null,
  blockers: [],
  ...overrides,
});

const addressOf = (slug: string | null): AirAppSiteAddressVO => ({
  available: true,
  suffix: "busabase.app",
  slug,
  address: `https://${slug ?? "site-x"}.busabase.app`,
  generatedAddress: "https://site-x.busabase.app",
});

const clients: QueryClient[] = [];
const renderAddress = ({
  slug = null,
  unavailable = {},
  state = siteState(),
  permission = "manage",
  locale = "en",
  view = addressOf(slug),
}: {
  slug?: string | null;
  unavailable?: Record<string, AirAppSiteAddressCheckVO["reason"]>;
  state?: AirAppSiteStateVO;
  permission?: ApiKeyPermissionLevel;
  locale?: CoreLocale;
  view?: AirAppSiteAddressVO;
} = {}) => {
  let current = view;
  const reasons = { ...unavailable };
  const read = vi.fn(async () => current);
  const check = vi.fn(async (name: string) => ({
    slug: name,
    available: !reasons[name],
    reason: reasons[name] ?? null,
  }));
  const set = vi.fn(async ({ slug: next }: { nodeId: string; slug: string }) => {
    current = addressOf(next);
    return current;
  });
  const clear = vi.fn(async () => {
    current = addressOf(null);
    return current;
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const orpc = {
    airapps: {
      siteState: { queryOptions: () => ({ queryKey: ["siteState"] }) },
      siteAddress: { queryOptions: () => ({ queryKey: ["siteAddress"], queryFn: read }) },
      siteCheckAddress: {
        queryOptions: ({ input }: { input: { slug: string } }) => ({
          queryKey: ["siteCheckAddress", input.slug],
          queryFn: () => check(input.slug),
        }),
      },
      siteSetAddress: { call: set },
      siteClearAddress: { call: clear },
    },
  } as unknown as BusabaseQueryUtils;
  render(
    <CoreI18nProvider locale={locale}>
      <QueryClientProvider client={client}>
        <SubmitPermissionProvider permissionLevel={permission}>
          <AirAppSiteAddress nodeId="node" orpc={orpc} state={state} />
        </SubmitPermissionProvider>
      </QueryClientProvider>
    </CoreI18nProvider>,
  );
  return { read, check, set, clear, invalidate, reasons };
};

const nameField = async () => (await screen.findByRole("textbox")) as HTMLInputElement;
const type = async (value: string) => fireEvent.change(await nameField(), { target: { value } });
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const status = () =>
  document
    .querySelector("[data-airapp-site-short-address-status]")
    ?.getAttribute("data-airapp-site-short-address-status");

afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  vi.restoreAllMocks();
});

describe("siteSlugFromInput", () => {
  it.each([
    ["HaoKe", "haoke"],
    ["  haoke ", "haoke"],
    ["https://haoke.busabase.app/login?x=1", "haoke"],
    ["haoke.busabase.app", "haoke"],
    ["shop.company.com", "shop.company.com"],
  ])("reads %j as %j", (input, expected) => {
    expect(siteSlugFromInput(input, "busabase.app")).toBe(expected);
  });
});

describe("choosing a short address", () => {
  it("shows nothing on a deployment without short addresses", async () => {
    const { read } = renderAddress({
      view: { available: false, suffix: null, slug: null, address: null, generatedAddress: null },
    });
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(document.querySelector("[data-airapp-site-short-address]")).toBeNull();
  });

  it("answers while typing, once per pause, and saves a free first name in one step", async () => {
    const { check, set, invalidate } = renderAddress();
    await nameField();
    expect(button("Save").disabled).toBe(true);
    await type("ha");
    // Too short to judge yet: it says what a name needs, without calling it wrong.
    expect(status()).toBe("idle");
    expect(screen.getByText(/Use 3 to 63/)).toBeTruthy();
    await type("hao");
    await type("haoke");
    await screen.findByText("haoke.busabase.app is free.");
    expect(check.mock.calls).toEqual([["haoke"]]);

    fireEvent.click(button("Save"));
    await waitFor(() =>
      expect(set).toHaveBeenCalledExactlyOnceWith({ nodeId: "node", slug: "haoke" }),
    );
    await screen.findByText("The original address still works: https://site-x.busabase.app");
    expect((await nameField()).value).toBe("haoke");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["siteState"] });
  });

  it.each([
    ["taken", "Another website already uses this name."],
    ["reserved", "This name is reserved. Choose another one."],
  ] as const)("says why a %s name cannot be saved", async (reason, text) => {
    const { set } = renderAddress({ unavailable: { alipay: reason } });
    await type("alipay");
    await screen.findByText(text);
    expect(status()).toBe("problem");
    expect(button("Save").disabled).toBe(true);
    const form = (await nameField()).closest("form");
    if (form) fireEvent.submit(form);
    expect(set).not.toHaveBeenCalled();
  });

  it("spots a badly formed name without asking the server", async () => {
    const { check } = renderAddress();
    await type("my shop");
    await waitFor(() => expect(status()).toBe("problem"));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(check).not.toHaveBeenCalled();
  });

  it("warns before a change cuts off the address people already have", async () => {
    const { set } = renderAddress({ slug: "old-name" });
    await type("new-name");
    await screen.findByText("new-name.busabase.app is free.");
    fireEvent.click(button("Save"));
    expect(
      screen.getByText(
        /old-name\.busabase\.app will stop working right away.*new-name\.busabase\.app/,
      ),
    ).toBeTruthy();
    expect(set).not.toHaveBeenCalled();
    fireEvent.click(button("Cancel"));
    expect(screen.queryByText(/will stop working/)).toBeNull();
    fireEvent.click(button("Save"));
    fireEvent.click(button("Change address"));
    await waitFor(() => expect(set).toHaveBeenCalledWith({ nodeId: "node", slug: "new-name" }));
  });

  it("asks before removing, then goes back to the original address", async () => {
    const { clear } = renderAddress({ slug: "haoke" });
    await nameField();
    fireEvent.click(button("Remove"));
    expect(clear).not.toHaveBeenCalled();
    fireEvent.click(button("Remove address"));
    await waitFor(() => expect(clear).toHaveBeenCalledOnce());
    await waitFor(async () => expect((await nameField()).value).toBe(""));
    expect(screen.queryByText(/original address still works/)).toBeNull();
  });

  it("explains a name that was taken between the check and the save", async () => {
    const { set, reasons } = renderAddress();
    set.mockImplementationOnce(async () => {
      reasons.haoke = "taken";
      throw new Error("This address is already taken. Choose a different one.");
    });
    await type("haoke");
    await screen.findByText("haoke.busabase.app is free.");
    fireEvent.click(button("Save"));
    await screen.findByText("Another website already uses this name.");
    expect((await nameField()).value).toBe("haoke");
  });

  it.each([
    {
      name: "a plan without websites",
      props: { state: siteState({ engine: "locked", lock: { planLabel: "Plus" } } as never) },
      text: /plan does not include Website/,
    },
    {
      name: "a member who may not publish",
      props: { permission: "write" as const },
      text: /owner or admin/i,
    },
    {
      name: "a website that is not live yet",
      props: { state: siteState({ liveVersion: null, publication: "not-live" as const }) },
      text: /Publish the website first/,
    },
  ])(
    "keeps the name readable and removable, but not changeable, for $name",
    async ({ props, text }) => {
      const { check, clear } = renderAddress({ slug: "haoke", ...props });
      const field = await nameField();
      expect(field.disabled).toBe(true);
      expect(field.value).toBe("haoke");
      expect(screen.getByText(text)).toBeTruthy();
      fireEvent.click(button("Remove"));
      fireEvent.click(button("Remove address"));
      await waitFor(() => expect(clear).toHaveBeenCalledOnce());
      expect(check).not.toHaveBeenCalled();
    },
  );

  it("speaks Chinese", async () => {
    renderAddress({ locale: "zh-CN", unavailable: { alipay: "reserved" } });
    await type("alipay");
    await screen.findByText("这个名字是保留的，换一个吧。");
    expect(screen.getByRole("heading", { name: "短网址" })).toBeTruthy();
  });
});
