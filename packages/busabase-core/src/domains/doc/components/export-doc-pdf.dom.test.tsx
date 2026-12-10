// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { exportDocToPdf } from "./export-doc-pdf";

const surfaceWith = (html: string) => {
  const surface = document.createElement("div");
  surface.innerHTML = `<div class="milkdown">${html}</div>`;
  document.body.append(surface);
  // jsdom has no layout: stand in for the browser's scroll-into-view.
  Element.prototype.scrollIntoView = vi.fn();
  return surface;
};

// jsdom's iframe window has no print(); capture the call on whichever window gets it.
const capturePrint = () => {
  const printed: { title: string; html: string; frameWindow: Window }[] = [];
  const descriptor = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentWindow");
  const spy = vi
    .spyOn(HTMLIFrameElement.prototype, "contentWindow", "get")
    .mockImplementation(function (this: HTMLIFrameElement) {
      const frameWindow = descriptor?.get?.call(this) as Window;
      frameWindow.print = () =>
        printed.push({
          title: document.title,
          html: frameWindow.document.body.innerHTML,
          frameWindow,
        });
      return frameWindow;
    });
  return { printed, spy };
};

afterEach(() => {
  document.body.innerHTML = "";
  document.title = "";
  vi.restoreAllMocks();
});

describe("exportDocToPdf", () => {
  it("does not open the print dialog for an empty document", async () => {
    const { printed } = capturePrint();
    expect(await exportDocToPdf("Empty", surfaceWith("   "))).toBe(false);
    expect(await exportDocToPdf("No surface", null)).toBe(false);
    expect(printed).toHaveLength(0);
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
  });

  it("prints a titled copy in an iframe, names the file after the doc, then cleans up", async () => {
    document.title = "Busabase";
    const { printed } = capturePrint();
    const surface = surfaceWith(
      '<div class="ProseMirror"><p contenteditable="true">正文 body</p></div>',
    );

    expect(await exportDocToPdf("活动策划", surface)).toBe(true);

    expect(printed).toHaveLength(1);
    // File name comes from the top document's title while the dialog is open.
    expect(printed[0]?.title).toBe("活动策划");
    expect(printed[0]?.html).toContain("活动策划");
    expect(printed[0]?.html).toContain("正文 body");
    // The copy reads as a document, not an editable surface.
    expect(printed[0]?.html).not.toContain('contenteditable="true"');

    printed[0]?.frameWindow.dispatchEvent(new Event("afterprint"));
    expect(document.title).toBe("Busabase");
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
  });

  it("scrolls lazy code blocks into view before copying, then restores the scroll position", async () => {
    const { printed } = capturePrint();
    const surface = surfaceWith(
      '<div class="milkdown-code-block"><span>ts</span></div><p>after</p>',
    );
    surface.scrollTop = 120;
    const block = surface.querySelector<HTMLElement>(".milkdown-code-block");
    // The renderer mounts only once the block has been scrolled to.
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
      if (this === block) {
        this.innerHTML = '<div class="cm-editor"><span>const x = 1;</span></div>';
        surface.scrollTop = 900;
      }
    });

    expect(await exportDocToPdf("Code", surface)).toBe(true);

    expect(printed[0]?.html).toContain("const x = 1;");
    expect(surface.scrollTop).toBe(120);
  });
});
