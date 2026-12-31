import { splitMarkers } from "openlib/utils/markdown-preview";

/** What the plugins need to know of a syntax tree, of Markdown (mdast) or of HTML (hast). */
interface TreeNode {
  type: string;
  value?: string;
  children?: TreeNode[];
  [key: string]: unknown;
}

/** Tags that format words: they are applied, or dropped while the words in them stay. */
const FORMATTING_TAGS = new Set(
  (
    "a abbr article aside b big blockquote br center cite code dd del details div dl dt em " +
    "figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img input ins kbd li main mark ol " +
    "p picture pre q rp rt ruby s samp section small source span strike strong sub summary sup " +
    "table tbody td tfoot th thead time tr tt u ul var wbr"
  ).split(" "),
);

const TAG = /<\/?([a-z][\w:.-]*)/gi;

/** Blocks that hold blocks: words need a paragraph of their own in there. */
const HOLDS_BLOCKS = new Set(["root", "blockquote", "listItem"]);

/** Shows each piece of HTML as it was typed, unless it `isFormatting`. */
const showTags = (isFormatting: (html: string) => boolean) => (tree: TreeNode) => {
  const visit = (parent: TreeNode) => {
    parent.children = parent.children?.map((node) => {
      visit(node);
      if (node.type !== "html" || !node.value || isFormatting(node.value)) return node;
      return HOLDS_BLOCKS.has(parent.type)
        ? { type: "code", value: node.value.replace(/[ \t]+$/gm, "") }
        : { type: "text", value: node.value };
    });
  };
  visit(tree);
};

/**
 * Shows a tag that is no formatting, such as `<id>` or `List<string>`.
 *
 * Markdown takes it for HTML, and making that safe drops it: "use <Button>
 * here" would read "use here" and nobody would know that a word is missing.
 */
export const showUnknownTags = () =>
  showTags((html) => [...html.matchAll(TAG)].every(([, name = ""]) => FORMATTING_TAGS.has(name)));

/**
 * The same for what somebody typed into a box, where even a known tag is a word:
 * "cp <source> <target>", "a<b and c>d". Only a line break, which a table
 * cannot do without, stays one. The phone knows no other tags either.
 */
export const showTypedTags = () => showTags((html) => /^<br[ \t]*\/?>$/i.test(html.trim()));

/** The tag name that a marker of `markInMarkdown` gets. No text can write it: it is not a safe tag. */
export const MARK_TAG = "text-mark";

/** Makes an element of each marker, once everything else has been made safe. */
export const placeMarks = () => (tree: TreeNode) => {
  const visit = (parent: TreeNode) => {
    parent.children = parent.children?.flatMap((node) => {
      visit(node);
      if (node.type !== "text" || !node.value) return [node];
      return splitMarkers(node.value).map((part) =>
        typeof part === "string"
          ? { type: "text", value: part }
          : { type: "element", tagName: MARK_TAG, properties: { index: part }, children: [] },
      );
    });
  };
  visit(tree);
};
