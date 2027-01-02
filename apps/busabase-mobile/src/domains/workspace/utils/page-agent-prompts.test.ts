import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildScreenPrompts, promptHost, promptScreen } from "./page-agent-prompts";

const cloud = {
  mode: "cloud",
  serverUrl: "https://busabase.example",
  selectedSpace: { id: "org1", name: "Acme", slug: null, plan: null },
} as const;

const textFor = (pathname: string, locale: "en" | "zh-CN" = "en", tab?: string) => {
  const screen = promptScreen(pathname, tab);
  const host = promptHost(cloud);
  if (!screen || !host) throw new Error(`no prompts for ${pathname}`);
  const { scenarios, textOf } = buildScreenPrompts(screen, host, locale);
  return textOf(scenarios[0]);
};

describe("promptScreen", () => {
  it.each([
    ["/drawer/home", undefined, "home", "/home"],
    ["/drawer/tasks", undefined, "tasks", "/tasks"],
    ["/drawer/tasks", "personal", "personal-tasks", "/tasks/personal"],
    ["/tasks/tsk1", undefined, "task", "/tasks/tsk1"],
    ["/change-requests/crq1", undefined, "change-request", "/inbox/crq1"],
    ["/change-requests/crq1/operations/op1", undefined, "change-request", "/inbox/crq1/op1"],
    ["/asset/ast1", undefined, "asset", "/assets/ast1"],
    ["/agents/helper", undefined, "agent", "/agents/helper"],
    ["/members/usr1", undefined, "person", "/members/usr1"],
  ])("%s (%s) is the page %s", (pathname, tab, page, path) => {
    expect(promptScreen(pathname, tab)).toEqual({ page, path });
  });

  it.each(["/tasks/new", "/drawer/settings", "/doc/nod1", "/base/nod1", "/", "/connect"])(
    "%s has none of its own",
    (pathname) => {
      expect(promptScreen(pathname)).toBeNull();
    },
  );

  // A new entry in the menu has to be given prompts, or be named here with its reason.
  it("knows every screen of the menu", () => {
    const screens = readdirSync(fileURLToPath(new URL("../../../../app/drawer", import.meta.url)))
      .filter((name) => name.endsWith(".tsx"))
      .map((name) => name.replace(".tsx", ""));
    // Phone-only lists of nodes, each of which has its own, and the settings.
    const without = ["bases", "records", "settings"];
    expect(screens.filter((name) => !promptScreen(`/drawer/${name}`)).sort()).toEqual(without);
  });
});

describe("what is copied", () => {
  it("opens with the page's address on the server the phone is connected to", () => {
    const [lead, address, blank, ...request] = textFor("/tasks/tsk1").split("\n");
    expect(lead).toBe("Follow this address to work on this task in Busabase:");
    expect(address).toBe("https://busabase.example/dashboard/org1/tasks/tsk1.skill");
    expect(blank).toBe("");
    expect(request.join("")).toMatch(/^Tell me in plain words what is asked/);
  });

  it("speaks the language of the app", () => {
    expect(textFor("/drawer/inbox", "zh-CN")).toMatch(
      /^照这个网址，处理 Busabase 的「收件箱」页面：\n/,
    );
  });

  it("names the one space of a self-hosted server", () => {
    const host = promptHost({ mode: "self-hosted", serverUrl: "http://192.168.1.5:15419" });
    const screen = promptScreen("/drawer/activity");
    if (!host || !screen) throw new Error("no host");
    const { scenarios, textOf } = buildScreenPrompts(screen, host, "en");
    expect(textOf(scenarios[0])).toContain(
      "http://192.168.1.5:15419/dashboard/local/activity.skill",
    );
  });

  it("has no address to give for the shared demo, nor before a space is chosen", () => {
    expect(promptHost({ mode: "demo", serverUrl: "https://demo.example" })).toBeNull();
    expect(promptHost({ mode: "cloud", serverUrl: "https://busabase.example" })).toBeNull();
  });
});
