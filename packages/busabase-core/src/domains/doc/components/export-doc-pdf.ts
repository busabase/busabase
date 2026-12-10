// Client-only. Exports the rendered Doc to PDF through the browser's own print
// pipeline ("Save as PDF"): no server round trip, and CJK text, code blocks,
// tables, images and Mermaid diagrams come out exactly as they read on screen.
//
// We print a *copy* of the reading surface inside a hidden same-origin iframe
// rather than `window.print()` on the dashboard itself — the app shell (sidebar,
// topbar, scroll containers with fixed heights) would otherwise be printed, and
// only the first screenful of a long, internally-scrolling doc would paginate.
// The iframe is a fresh light-theme document (no `.dark` on its <html>), so a
// dark-mode reader still gets a white, ink-friendly PDF to forward.

const PRINT_CSS = `
  @page { margin: 16mm 14mm; }
  html, body { background: #fff !important; color: #111 !important; height: auto !important; overflow: visible !important; }
  body { margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .doc-pdf-title { margin: 0 0 20px; font-size: 28px; font-weight: 600; line-height: 1.25; }
  .milkdown, .milkdown .ProseMirror { height: auto !important; overflow: visible !important; max-width: none !important; }
  .milkdown .ProseMirror { padding: 0 !important; }
  .milkdown .block-handle, .milkdown .operation-item, .doc-mermaid-staging { display: none !important; }
  pre, table, img, svg, blockquote, tr { break-inside: avoid; }
  h1, h2, h3, h4 { break-after: avoid; }
  a { color: inherit; }
`;

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

const waitForImages = async (doc: Document) => {
  const pending = Array.from(doc.images).filter((img) => !img.complete);
  await Promise.all(
    pending.map(
      (img) =>
        new Promise<void>((resolve) => {
          img.addEventListener("load", () => resolve(), { once: true });
          img.addEventListener("error", () => resolve(), { once: true });
        }),
    ),
  );
};

const waitForStyles = async (doc: Document) => {
  const links = Array.from(doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'));
  await Promise.all(
    links.map(
      (link) =>
        new Promise<void>((resolve) => {
          if (link.sheet) return resolve();
          link.addEventListener("load", () => resolve(), { once: true });
          link.addEventListener("error", () => resolve(), { once: true });
        }),
    ),
  );
};

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

// Code blocks and Mermaid diagrams only mount their real renderer (CodeMirror,
// the diagram SVG) once they scroll into view. Copying the DOM as-is would put
// the raw, unrendered source of every block the reader never scrolled to into
// the PDF. So walk the blocks into view first, wait for each to render, and put
// the scroll position back. Capped per block: a block that never renders still
// exports (as its source text) instead of hanging the export.
// A Mermaid block also has to load the diagram engine and lay the SVG out, so it gets longer.
const BLOCK_RENDER_TIMEOUT_MS = 8000;
const hydrateLazyBlocks = async (scroller: HTMLElement, content: HTMLElement) => {
  const top = scroller.scrollTop;
  const blocks = Array.from(content.querySelectorAll<HTMLElement>(".milkdown-code-block"));
  for (const block of blocks) {
    const isRendered = () => {
      if (!block.querySelector(".cm-editor")) return false;
      // The editor mounts first; for Mermaid the diagram (or its error note) follows.
      if (!/^\s*mermaid\b/i.test(block.textContent ?? "")) return true;
      return Boolean(block.querySelector(".doc-mermaid-preview svg, .doc-mermaid-error"));
    };
    if (isRendered()) continue;
    block.scrollIntoView({ block: "center" });
    const deadline = Date.now() + BLOCK_RENDER_TIMEOUT_MS;
    while (!isRendered() && Date.now() < deadline) await sleep(50);
  }
  scroller.scrollTop = top;
};

/**
 * Opens the browser's print dialog for `content` (the doc's rendered `.milkdown`
 * root). Resolves once the dialog has been handed off, not once the user saves.
 * Returns false when there was nothing to print.
 */
export async function exportDocToPdf(
  title: string,
  surface: HTMLElement | null | undefined,
): Promise<boolean> {
  const content = surface?.querySelector<HTMLElement>(".milkdown");
  if (!surface || !content || !content.textContent?.trim()) return false;

  await hydrateLazyBlocks(surface, content);

  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.tabIndex = -1;
  // Off-screen but laid out at a real page width, so images/tables size sanely.
  iframe.style.cssText =
    "position:fixed;left:-10000px;top:0;width:794px;height:1123px;border:0;visibility:hidden";
  document.body.appendChild(iframe);

  const frameDoc = iframe.contentDocument;
  const frameWindow = iframe.contentWindow;
  if (!frameDoc || !frameWindow) {
    iframe.remove();
    return false;
  }

  // Reuse the app's own stylesheets so the PDF matches the reading view
  // (typography, tables, code theme). `<base>` keeps relative URLs resolving.
  const head = Array.from(
    document.head.querySelectorAll('link[rel="stylesheet"], style'),
    (node) => node.outerHTML,
  ).join("\n");
  const safeTitle = title.replace(/[<>&"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
  frameDoc.open();
  frameDoc.write(
    `<!doctype html><html lang="${document.documentElement.lang || "en"}"><head><meta charset="utf-8">` +
      `<base href="${document.baseURI}"><title>${safeTitle}</title>${head}` +
      `<style>${PRINT_CSS}</style></head><body></body></html>`,
  );
  frameDoc.close();

  const heading = frameDoc.createElement("h1");
  heading.className = "doc-pdf-title";
  heading.textContent = title;
  const wrapper = frameDoc.createElement("div");
  wrapper.append(heading, frameDoc.importNode(content, true));
  // The cloned editor must read as a document, not an editable surface.
  for (const el of wrapper.querySelectorAll("[contenteditable]")) {
    el.setAttribute("contenteditable", "false");
  }
  frameDoc.body.append(wrapper);

  await waitForStyles(frameDoc);
  await Promise.all([waitForImages(frameDoc), frameDoc.fonts?.ready]);
  await nextFrame();

  // Chrome/Edge name the saved file after the *top* document's title, so borrow
  // it for the duration of the dialog and put it back afterwards.
  const previousTitle = document.title;
  document.title = title;
  const cleanup = () => {
    document.title = previousTitle;
    iframe.remove();
  };
  frameWindow.addEventListener("afterprint", cleanup, { once: true });
  // Safety net: some browsers never fire afterprint on an iframe.
  window.setTimeout(cleanup, 5 * 60 * 1000);

  frameWindow.focus();
  frameWindow.print();
  return true;
}
