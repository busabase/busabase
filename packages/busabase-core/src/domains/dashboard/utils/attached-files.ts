import { buildAssetContentUrl } from "../../assets/utils/asset-content-url";

/**
 * Files that go along with somebody's words. The words name them, each on a line
 * of its own at the end, so whoever reads the text anywhere — here, on a phone,
 * in an email, an agent through the API — finds the files in it.
 */
export interface AttachedFile {
  assetId: string;
  name: string;
  /** Shown as the picture it is, not as a file to open. */
  isPicture: boolean;
}

/** Pictures every browser can draw. */
const PICTURE_TYPES = new Set([
  "image/avif",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/svg+xml",
  "image/webp",
]);

export const isPictureType = (mimeType: string): boolean =>
  PICTURE_TYPES.has(mimeType.toLowerCase());

/** A file name as the words of a link: nothing in it may end the link, be a tag or format it. */
const toLabel = (name: string): string =>
  name
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[[<]/g, "(")
    .replace(/[\]>]/g, ")")
    .replace(/[\\`*~]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\$&");

const fromLabel = (label: string): string => label.replace(/\\([\\`*~_])/g, "$1");

const toLine = ({ assetId, isPicture, name }: AttachedFile): string =>
  `${isPicture ? "!" : ""}[${toLabel(name)}](${buildAssetContentUrl(assetId)})`;

/** The words with their files. */
export const withAttachedFiles = (words: string, files: readonly AttachedFile[]): string =>
  [words, ...files.map(toLine)].filter(Boolean).join("\n\n");

const LAST_FILE = /(?:^|\n)[ \t]*(!?)\[([^\]\n]*)\]\(\/api\/assets\/([\w-]+)\/raw\)\s*$/;

/** The reverse, to change words that were sent: the files at the end, and what is above them. */
export const splitAttachedFiles = (text: string): { files: AttachedFile[]; words: string } => {
  const files: AttachedFile[] = [];
  let words = text;
  for (let last = LAST_FILE.exec(words); last; last = LAST_FILE.exec(words)) {
    const [, mark, label = "", assetId = ""] = last;
    files.unshift({ assetId, isPicture: mark === "!", name: fromLabel(label) });
    words = words.slice(0, last.index).trimEnd();
  }
  return { files, words };
};

const FILE_ADDRESS = /^\/api\/assets\/([\w-]+)\/raw$/;

/** The file a link in somebody's words leads to, if it leads to one. */
export const attachedAssetId = (href: string): string | null =>
  FILE_ADDRESS.exec(href)?.[1] ?? null;
