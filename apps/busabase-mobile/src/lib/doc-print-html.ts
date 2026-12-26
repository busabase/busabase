import { docBodyLeadsWithTitle } from "busabase-core/domains/doc/utils/leading-title";
import MarkdownIt from "markdown-it";
import { markdownPreviewSource } from "openlib/utils/markdown-preview";
import { resolveAttachmentUrl } from "./attachment";
import { markdownMediaFor } from "./markdown-media";

// White paper, black ink, whatever theme the phone is in. Sizes and page rules
// follow the web's own PDF export (`export-doc-pdf.ts`).
const PRINT_CSS = `
  @page { size: A4; margin: 16mm 14mm; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #fff; color: #111; font: 11pt/1.65 -apple-system, "Noto Sans", "PingFang SC", "Noto Sans CJK SC", sans-serif; overflow-wrap: anywhere; }
  h1, h2, h3, h4, h5, h6 { line-height: 1.3; margin: 1.2em 0 0.5em; break-after: avoid; }
  h1 { font-size: 20pt; } h2 { font-size: 15pt; } h3 { font-size: 12.5pt; } h4, h5, h6 { font-size: 11pt; }
  body > :first-child { margin-top: 0; }
  p, ul, ol, blockquote, table, pre { margin: 0 0 0.8em; }
  ul, ol { padding-left: 1.6em; }
  li.task { list-style: none; margin-left: -1.3em; }
  a { color: inherit; }
  img { display: block; max-width: 100%; max-height: 230mm; margin: 0.6em 0; }
  blockquote { border-left: 3px solid #d6dada; padding-left: 12px; color: #444; }
  code { background: #f1f3f3; padding: 0 3px; font: 0.9em ui-monospace, Menlo, "Roboto Mono", monospace; }
  pre { background: #f1f3f3; padding: 10px 12px; white-space: pre-wrap; }
  pre code { background: none; padding: 0; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #c9cdcd; padding: 5px 8px; text-align: left; vertical-align: top; }
  th { background: #f1f3f3; }
  hr { border: 0; border-top: 1px solid #d6dada; margin: 1.4em 0; }
  pre, img, blockquote, tr { break-inside: avoid; }
`;

const escapeHtml = (value: string) =>
  value.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

/**
 * A Doc as one printable HTML page.
 *
 * Raw HTML in the Markdown stays text (`html: false`), so a Doc written by
 * someone else cannot run a script while it is being printed. A line break is
 * the one tag people really type, mostly in table cells, so that one is kept.
 */
export const buildDocPrintHtml = ({
  title,
  body,
  serverUrl,
}: {
  title: string;
  body: string;
  serverUrl: string | null;
}): string => {
  const markdown = new MarkdownIt({ html: false, linkify: true });
  markdown.renderer.rules.text = (tokens, index) =>
    escapeHtml(tokens[index]?.content ?? "").replace(/&#60;br\s*\/?&#62;/gi, "<br>");
  // "- [ ] …" prints as a box instead of a bullet.
  markdown.core.ruler.push("task_items", (state) => {
    state.tokens.forEach((token, index) => {
      const item = state.tokens[index - 2];
      const text = token.children?.[0];
      const box = /^\[([ xX])\] /.exec(text?.content ?? "");
      if (token.type !== "inline" || item?.type !== "list_item_open" || !text || !box) return;
      item.attrSet("class", "task");
      text.content = `${box[1] === " " ? "☐" : "☑"} ${text.content.slice(box[0].length)}`;
    });
    return true;
  });
  markdown.renderer.rules.image = (tokens, index) => {
    const token = tokens[index];
    const alt = token?.content ?? "";
    const { kind, uri } = markdownMediaFor(token?.attrGet("src") ?? "", serverUrl);
    const url = escapeHtml(uri);
    // Paper cannot play a clip, so a video prints as its name, linked.
    return kind === "video"
      ? `<a href="${url}">▶ ${escapeHtml(alt || uri.split("/").pop() || uri)}</a>`
      : `<img src="${url}" alt="${escapeHtml(alt)}">`;
  };
  markdown.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
    const token = tokens[index];
    token?.attrSet("href", resolveAttachmentUrl(serverUrl, token.attrGet("href") ?? ""));
    return renderer.renderToken(tokens, index, options);
  };
  // Agents often open a Doc with its own title; print it once.
  const heading = docBodyLeadsWithTitle(body, title) ? "" : `<h1>${escapeHtml(title)}</h1>`;
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${escapeHtml(title)}</title><style>${PRINT_CSS}</style></head>` +
    `<body>${heading}${markdown.render(markdownPreviewSource(body))}</body></html>`
  );
};

/** A Doc's name as a file name every system accepts. */
export const pdfFileName = (title: string): string => {
  const safe = title
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    // A leading dot hides the file, and a long name is cut by some systems mid-character.
    .replace(/^\.+/, "");
  return `${[...safe].slice(0, 80).join("").trim() || "document"}.pdf`;
};
