// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { RichText } from "./rich-text";

const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));
vi.mock("mermaid", () => ({ default: mermaid }));

const FLOW = "flowchart LR\n  accTitle: How a buyer gets the code\n  A[Pays] --> B[Invited]";
const DRAWN = '<svg id="x" width="100%" style="max-width: 300px" viewBox="0 0 300 80"><g/></svg>';
const PLAN = '<svg viewBox="0 0 200 100"><title>The shop</title><text>A&nbsp;<br>B</text></svg>';
const fence = (language: string, code: string) => `\`\`\`${language}\n${code}\n\`\`\``;

let host: HTMLElement;
let root: Root;

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 30))));
const show = async (text: string) => {
  await act(async () => {
    root.render(
      <CoreI18nProvider locale="en">
        <RichText>{text}</RichText>
      </CoreI18nProvider>,
    );
  });
  await vi.waitFor(async () => {
    await settle();
    if (!host.querySelector("[data-streamdown], .break-words > div > *"))
      throw new Error("loading");
  }, 20_000);
  await settle();
};
const picture = () => host.querySelector("img");
const sourceOf = (img: HTMLImageElement | null) =>
  decodeURIComponent((img?.getAttribute("src") ?? "").replace(/^data:image\/svg\+xml[^,]*,/, ""));

beforeEach(() => {
  mermaid.initialize.mockReset();
  mermaid.render.mockReset();
  mermaid.render.mockResolvedValue({ svg: DRAWN });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  document.documentElement.classList.remove("dark");
});

describe("what a task draws", () => {
  it("shows a mermaid block as a picture named by its title", async () => {
    await show(`Before\n\n${fence("mermaid", FLOW)}\n\nAfter`);
    expect(mermaid.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ securityLevel: "strict", htmlLabels: false }),
    );
    expect(mermaid.render.mock.calls[0]?.[1]).toContain("A[Pays] --> B[Invited]");
    expect(picture()?.alt).toBe("How a buyer gets the code");
    expect([picture()?.width, picture()?.height]).toEqual([300, 80]);
    expect(host.querySelector("pre")).toBeNull();
    expect(host.textContent).toContain("After");
  }, 30_000);

  it("draws it again when the theme changes", async () => {
    await show(fence("mermaid", FLOW));
    expect(mermaid.render).toHaveBeenCalledTimes(1);
    document.documentElement.classList.add("dark");
    await settle();
    expect(mermaid.initialize).toHaveBeenLastCalledWith(expect.objectContaining({ theme: "dark" }));
    expect(mermaid.render).toHaveBeenCalledTimes(2);
  }, 30_000);

  it("leaves the code there when it cannot be drawn", async () => {
    mermaid.render.mockRejectedValue(new Error("Parse error"));
    await show(fence("mermaid", "flowchart LR\n A --"));
    expect(picture()).toBeNull();
    expect(host.querySelector("pre")?.textContent).toContain("A --");
  }, 30_000);

  it("shows an svg block as a picture, also when it is only HTML-correct", async () => {
    await show(fence("svg", PLAN));
    expect(picture()?.alt).toBe("The shop");
    expect(sourceOf(picture())).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(sourceOf(picture())).not.toContain("&nbsp;");
    expect(mermaid.render).not.toHaveBeenCalled();
  }, 30_000);

  it("never puts what somebody wrote in an svg into the page itself", async () => {
    await show(
      fence("svg", '<svg viewBox="0 0 9 9" onload="alert(1)"><script>alert(2)</script></svg>'),
    );
    expect(picture()?.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
    expect(document.querySelector("svg script, svg[onload], script")).toBeNull();
  }, 30_000);

  it("leaves other code as code, and an svg block without a picture as well", async () => {
    await show(`${fence("sql", "select 1")}\n\n${fence("svg", "nothing drawn")}`);
    expect(picture()).toBeNull();
    expect(host.querySelectorAll("pre")).toHaveLength(2);
  }, 30_000);

  it("opens a picture large, but follows the link it is in", async () => {
    await show(
      "![a shelf](/api/assets/ast_1/raw)\n\n[![badge](https://x.test/b.png)](https://x.test)",
    );
    expect(host.querySelector("a img")).not.toBeNull();
    expect(host.querySelector("a button")).toBeNull();
    await act(async () => host.querySelector<HTMLElement>("button")?.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("a shelf");
    expect(dialog?.querySelector("img")?.getAttribute("src")).toBe("/api/assets/ast_1/raw");
  }, 30_000);
});
