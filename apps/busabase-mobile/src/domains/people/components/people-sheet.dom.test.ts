// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PersonVO } from "busabase-contract/domains/people/types";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemberChip } from "./MemberChip";
import { PeopleSheetProvider } from "./PeopleSheet";
import { IdentityLink, PersonName } from "./PersonName";

const { answers, push } = vi.hoisted(() => ({
  push: vi.fn(),
  answers: {
    person: (): unknown => null,
    tasks: 0,
    connections: [] as unknown[],
    viewerId: "me",
  },
}));

// Same RN Web harness as node-share-password-section.dom.test.ts: RN Web's peers must share
// the renderer's React instance.
vi.mock("react", async () => {
  const { createRequire } = await import("node:module");
  const fromWeb = createRequire(createRequire(import.meta.url).resolve("react-native-web"));
  return vi.importActual(fromWeb.resolve("react"));
});
vi.mock("react-dom/client", async () => {
  const { createRequire } = await import("node:module");
  const fromWeb = createRequire(createRequire(import.meta.url).resolve("react-native-web"));
  return vi.importActual(fromWeb.resolve("react-dom/client"));
});
vi.mock("react-native", async () => vi.importActual("react-native-web"));
vi.mock("expo-haptics", () => ({
  impactAsync: vi.fn(),
  notificationAsync: vi.fn(),
  ImpactFeedbackStyle: { Light: "light" },
  NotificationFeedbackType: { Warning: "warning" },
}));
vi.mock("expo-router", () => ({ useRouter: () => ({ push }) }));
vi.mock("lucide-react-native", () => ({ Bot: () => null }));
vi.mock("~/components/native-screen", () => ({
  NativeBottomSheet: ({ children, visible }: { children: ReactNode; visible: boolean }) =>
    visible ? createElement("section", { role: "dialog" }, children) : null,
  NativeInlineError: ({ message }: { message: string }) => createElement("p", null, message),
}));
vi.mock("~/i18n", () => ({
  useI18n: () => ({
    locale: "zh-CN",
    t: { common: { loading: "" }, recordView: { formerMember: "已离开" } },
  }),
}));
vi.mock("~/connection/connection-store", () => ({
  useConnection: () => ({ state: { connection: { cloudUser: { id: answers.viewerId } } } }),
}));
vi.mock("~/domains/workspace/hooks/use-mobile-query-recovery", () => ({
  useMobileQueryRecovery: () => true,
}));
vi.mock("~/api/use-busabase-orpc", () => {
  const route = (name: string, answer: () => unknown) => ({
    queryOptions: (options?: unknown) => ({
      queryKey: [name, options],
      queryFn: async () => answer(),
    }),
  });
  return {
    useBusabaseOrpc: () => ({
      client: {},
      orpc: {
        spaces: { person: route("person", () => answers.person()) },
        tasks: { list: route("tasks", () => ({ items: [], total: answers.tasks })) },
        agents: {
          connections: {
            list: route("connections", () => answers.connections),
            detail: route("connection", () => ({ connectedBy: { id: "lin", name: "林晓" } })),
          },
        },
      },
    }),
  };
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const LIN = { id: "lin", name: "林晓", email: null, image: null };
const person = (more: Partial<PersonVO> = {}): PersonVO => ({
  ...LIN,
  role: "member",
  formerMember: false,
  groups: [{ id: "g1", name: "设计组" }],
  ...more,
});

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  push.mockClear();
  Object.assign(answers, { person, tasks: 2, connections: [], viewerId: "me" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const show = async (children: ReactNode, withCards = true) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const content = withCards ? createElement(PeopleSheetProvider, null, children) : children;
  await act(async () =>
    root.render(createElement(QueryClientProvider, { client: queryClient }, content)),
  );
};
const card = () => document.querySelector('[role="dialog"]');
const button = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="link"], [role="button"], button')].find(
    (one) => one.textContent === name || one.getAttribute("aria-label") === name,
  );
const press = async (name: string) => {
  const target = button(name);
  if (!target) throw new Error(`nothing to press called ${name}`);
  await act(async () => target.click());
  // The answers of the server.
  await act(async () => new Promise((done) => setTimeout(done, 20)));
};

describe("the card of a person on a phone", () => {
  it("says who they are and leads to a task for them and to their page", async () => {
    await show(createElement(PersonName, { user: LIN }));
    expect(card()).toBeNull();
    await press("林晓");
    expect(card()?.textContent).toContain("成员 · 设计组");
    expect(card()?.textContent).toContain("2");

    await press("请 TA 办");
    expect(push).toHaveBeenLastCalledWith({
      pathname: "/tasks/new",
      params: { assignee: "lin" },
    });
    expect(card()).toBeNull();

    await press("林晓");
    await press("看详情");
    expect(push).toHaveBeenLastCalledWith({ pathname: "/members/[id]", params: { id: "lin" } });
  });

  it("asks nothing of somebody who left, nor of the viewer", async () => {
    answers.person = () => person({ formerMember: true });
    await show(createElement(PersonName, { user: LIN }));
    await press("林晓");
    expect(card()?.textContent).toContain("已离开");
    expect(button("请 TA 办")).toBeUndefined();
    expect(button("看详情")).toBeDefined();
  });

  it("does not offer the viewer to ask themself", async () => {
    answers.viewerId = "lin";
    await show(createElement(PersonName, { user: LIN }));
    await press("林晓");
    expect(button("请 TA 办")).toBeUndefined();
  });

  it("has no page to open on a server from before it", async () => {
    answers.person = () => {
      throw Object.assign(new Error("Not found"), { code: "NOT_FOUND" });
    };
    await show(createElement(PersonName, { user: LIN }));
    await press("林晓");
    expect(card()?.textContent).toContain("林晓");
    expect(button("看详情")).toBeUndefined();
    expect(button("请 TA 办")).toBeDefined();
  });

  it("opens from a cell, unless the whole row is pressed", async () => {
    await show(createElement(MemberChip, { id: "lin", user: LIN, within: true }));
    expect(button("林晓")).toBeUndefined();
    await show(createElement(MemberChip, { id: "lin", user: LIN, within: false }));
    await press("林晓");
    expect(card()).not.toBeNull();
  });
});

describe("names that are only words", () => {
  it("is so without the sheet, and for an id that nobody could name", async () => {
    await show(createElement(PersonName, { user: LIN }), false);
    expect(host.textContent).toBe("林晓");
    expect(button("林晓")).toBeUndefined();
    await show(createElement(PersonName, { fallbackId: "producer", user: null }));
    expect(document.querySelector('[role="link"]')).toBeNull();
  });
});

describe("the card of an agent on a phone", () => {
  const connection = {
    slug: "acprouter:helper",
    agentName: "小助手",
    transport: "remote-websocket",
    connected: true,
    ownedByCurrentUser: true,
  };
  const name = createElement(
    IdentityLink,
    { who: { agent: { name: "小助手", slug: connection.slug } } } as never,
    "@小助手",
  );

  it("offers a chat with what the viewer connected, and says who did", async () => {
    answers.connections = [connection];
    await show(name);
    await press("@小助手");
    expect(card()?.textContent).toContain("林晓");
    expect(button("跟它说")).toBeDefined();
    await press("看详情");
    expect(push).toHaveBeenLastCalledWith({
      pathname: "/agents/[slug]",
      params: { slug: connection.slug },
    });
  });

  it("offers no chat with what somebody else connected", async () => {
    answers.connections = [{ ...connection, ownedByCurrentUser: false }];
    await show(name);
    await press("@小助手");
    expect(button("跟它说")).toBeUndefined();
    expect(button("看详情")).toBeDefined();
  });
});
