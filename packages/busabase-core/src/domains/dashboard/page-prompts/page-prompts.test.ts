import { describe, expect, it } from "vitest";
import { matchAgentAddress, WORKSPACE_ADDRESSES } from "../../../agent-addresses";
import { coreMessagesByLocale } from "../../../i18n/catalog";
import { fmt } from "../../../i18n/fmt";
import type { CoreLocale } from "../../../i18n/locales";
import { renderPromptForDispatch } from "../helpers/agent-prompt-dispatch";
import { renderAgentGuide } from "../helpers/node-guide";
import { hasPromptSlots, listPromptSlots } from "../helpers/prompt-slots";
import { buildPagePrompts, promptPageNames } from "./build";
import { isPromptPage, PAGE_PROMPTS, type PromptPage } from "./catalog";
import { loadPagePromptCopy } from "./load";

const LOCALES = Object.keys(coreMessagesByLocale) as CoreLocale[];
const PAGES = Object.keys(PAGE_PROMPTS) as PromptPage[];
const CLOUD = { edition: "cloud", origin: "https://busabase.example", spaceId: "org1" } as const;

const build = async (
  locale: CoreLocale,
  page: PromptPage,
  extra: { title?: string; path?: string } = {},
) =>
  buildPagePrompts(
    { page, path: extra.path ?? `/${page}`, title: extra.title, spaceId: "org1" },
    await loadPagePromptCopy(locale),
    promptPageNames(coreMessagesByLocale[locale]),
  );

/** What lands on the clipboard. */
const copied = (prompt: Awaited<ReturnType<typeof build>>["scenarios"][number]) =>
  renderPromptForDispatch({
    body: prompt.body,
    target: prompt.target,
    footer: prompt.footer,
    guideText: renderAgentGuide(prompt.guide, CLOUD),
    leadIn: "",
    connectionCheck: "",
    fmt,
  });

describe("which pages have prompts", () => {
  // A node and a record bring their own; a view is a node's page.
  const WITH_THEIR_OWN = ["node", "record", "view"];

  it("covers every page of a space, so a new page cannot be forgotten", () => {
    const missing = WORKSPACE_ADDRESSES.map((address) => address.id).filter(
      (id) => !WITH_THEIR_OWN.includes(id) && !isPromptPage(id),
    );
    expect(missing).toEqual([]);
  });

  it("names no page that does not exist", () => {
    const ids = new Set(WORKSPACE_ADDRESSES.map((address) => address.id));
    expect(PAGES.filter((page) => !page.startsWith("settings-") && !ids.has(page))).toEqual([]);
  });

  it.each([
    ["/tasks", "tasks"],
    ["/tasks/personal", "personal-tasks"],
    ["/tasks/tgrabc", "task-group"],
    ["/tasks/tskabc", "task"],
    ["/inbox/crq1/opr1", "change-request"],
    ["/home", "home"],
  ])("reads %s as %s", (path, page) => {
    expect(matchAgentAddress(WORKSPACE_ADDRESSES, path)?.address.id).toBe(page);
  });
});

describe.each(LOCALES)("%s", (locale) => {
  it("has a name for every request, and no two alike on one page", async () => {
    for (const page of PAGES) {
      const { scenarios } = await build(locale, page);
      expect(scenarios.length, page).toBeGreaterThan(0);
      const labels = scenarios.map((prompt) => prompt.label);
      expect(new Set(labels).size, page).toBe(labels.length);
      for (const label of labels) expect(label.length, `${page}: ${label}`).toBeLessThanOrEqual(48);
    }
  });

  it("copies one sentence, the page's address and the request", async () => {
    for (const page of PAGES) {
      const { scenarios } = await build(locale, page, { path: `/${page}` });
      for (const prompt of scenarios) {
        const [lead, address, blank, ...task] = copied(prompt).split("\n");
        expect(lead, prompt.key).toContain("Busabase");
        expect(address).toBe(`https://busabase.example/dashboard/org1/${page}.skill`);
        expect(blank).toBe("");
        expect(task, prompt.key).toHaveLength(1);
        // Nothing left to fill in, and no name of a key where words belong.
        expect(copied(prompt), prompt.key).not.toMatch(/[{}]|undefined/);
      }
    }
  });

  it("offers a choice of periods whose default is one of the choices", async () => {
    for (const page of PAGES) {
      for (const prompt of (await build(locale, page)).scenarios) {
        if (!prompt.bodyTemplate) continue;
        expect(hasPromptSlots(prompt.bodyTemplate)).toBe(true);
        for (const slot of listPromptSlots(prompt.bodyTemplate)) {
          expect(slot.options, prompt.key).toHaveLength(3);
          expect(slot.options, prompt.key).toContain(slot.defaultValue);
        }
      }
    }
  });
});

describe("a page about one thing", () => {
  it("names it once its title is known", async () => {
    const task = await build("en", "task", { title: "Call the printer", path: "/tasks/tsk1" });
    expect(task.subject).toBe("Call the printer");
    expect(copied(task.scenarios[0] as (typeof task.scenarios)[number])).toContain(
      'the task "Call the printer"',
    );
    const loading = await build("en", "task", { path: "/tasks/tsk1" });
    expect(loading.subject).toBeUndefined();
    expect(loading.target).toBe("this task");
  });

  it("keeps a long or many-line title on the first line", async () => {
    const { guide } = await build("en", "task", { title: `One\n\ntwo ${"x".repeat(200)}` });
    expect(guide.lead).not.toContain("\n");
    expect(guide.lead.length).toBeLessThan(200);
  });

  it("does not read a title as a template", async () => {
    const { guide } = await build("en", "task", { title: "{product} {what}" });
    expect(guide.lead).toContain('"{product} {what}"');
  });
});
