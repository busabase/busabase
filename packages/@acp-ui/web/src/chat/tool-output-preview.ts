/**
 * Bounded previews for tool-call payloads shown in the chat work trail.
 *
 * A single tool result can be megabytes. The PenPot MCP `export_shape` tool, for
 * example, returns its PNG as an inline base64 image block, and the pi runner
 * serializes an image-only result into one JSON string (`{"content":[{"type":
 * "image","data":"<3 MB of base64>"}]}`). Handing a string like that to the
 * syntax highlighter tokenizes one multi-megabyte line on the main thread and
 * freezes the tab for minutes. Everything here is pure and cheap so the tool
 * cards can decide what to render before anything heavy happens:
 *
 * - {@link extractToolResultMedia} recognizes MCP-style `content` blocks (as an
 *   object or as that serialized string) so images render as images.
 * - {@link stringifyForDisplay} pretty-prints JSON with base64 blobs elided.
 * - {@link shouldHighlight} / {@link sliceForPreview} keep oversized text out of
 *   the highlighter and out of the DOM.
 *
 * Isomorphic: no React, no DOM, no server imports.
 */

/** Text longer than this is shown as plain text instead of being syntax-highlighted. */
export const MAX_HIGHLIGHT_CHARS = 20_000;
/** Characters of an oversized text shown before the user asks for more. */
export const INITIAL_PREVIEW_CHARS = 20_000;
/** How many more characters each "show more" reveals. */
export const PREVIEW_STEP_CHARS = 80_000;
/** Hard ceiling on characters rendered into the DOM; the rest is reachable via copy. */
export const MAX_PREVIEW_CHARS = 200_000;
/** Images larger than this are not decoded until the user asks for the preview. */
export const MAX_AUTO_PREVIEW_IMAGE_BYTES = 8 * 1024 * 1024;
/** Strings at least this long that look like base64 are elided in JSON views. */
export const BASE64_ELIDE_MIN_CHARS = 1_024;
/** Never try to JSON.parse a string output larger than this. */
const MAX_PARSE_CHARS = 64 * 1024 * 1024;

export interface ToolResultImage {
  mimeType: string;
  /** Base64 payload (no `data:` prefix). */
  data: string;
  /** Decoded size in bytes, estimated from the base64 length. */
  byteLength: number;
}

export interface ToolResultMedia {
  images: ToolResultImage[];
  texts: string[];
}

/** Decoded byte size of a base64 string, without decoding it. */
export function estimateBase64Bytes(base64: string): number {
  const length = base64.length;
  if (length === 0) return 0;
  let padding = 0;
  if (base64.endsWith("==")) padding = 2;
  else if (base64.endsWith("=")) padding = 1;
  return Math.max(0, Math.floor((length * 3) / 4) - padding);
}

/**
 * Human-readable size, e.g. `2.3 MB`, `840 KB`, `512 B`. Units stay Latin in every
 * language; only the decimal separator follows `locale`.
 */
export function formatByteSize(bytes: number, locale = "en"): string {
  const number = (value: number, maximumFractionDigits: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits }).format(value);
  if (bytes < 1024) return `${number(bytes, 0)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${number(kb, kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  return `${number(mb, mb < 10 ? 1 : 0)} MB`;
}

const BASE64_SAMPLE = /^[A-Za-z0-9+/_-]+={0,2}$/;

/**
 * Cheap base64 check for long strings: samples the head and tail instead of
 * scanning megabytes, and requires no whitespace in the samples.
 */
export function looksLikeBase64(value: string): boolean {
  if (value.length < BASE64_ELIDE_MIN_CHARS) return false;
  const head = value.slice(0, 256);
  const tail = value.slice(-256);
  return BASE64_SAMPLE.test(head) && BASE64_SAMPLE.test(tail);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toImage(block: Record<string, unknown>): ToolResultImage | null {
  if (block.type === "image" && typeof block.data === "string") {
    const mimeType =
      typeof block.mimeType === "string" && block.mimeType.startsWith("image/")
        ? block.mimeType
        : "image/png";
    return { mimeType, data: block.data, byteLength: estimateBase64Bytes(block.data) };
  }
  // Raw MCP embedded resource carrying an image blob.
  if (block.type === "resource" && isRecord(block.resource)) {
    const { blob, mimeType } = block.resource;
    if (typeof blob === "string" && typeof mimeType === "string" && mimeType.startsWith("image/")) {
      return { mimeType, data: blob, byteLength: estimateBase64Bytes(blob) };
    }
  }
  return null;
}

function parseSerializedResult(output: string): unknown {
  if (output.length > MAX_PARSE_CHARS) return undefined;
  const start = output.trimStart();
  // Serialized tool results are JSON objects; skip everything else without parsing.
  if (!start.startsWith("{") || !output.trimEnd().endsWith("}")) return undefined;
  // `"content"` appears near the top of a serialized result; avoid parsing big
  // JSON blobs that are not tool results.
  if (!start.slice(0, 4096).includes('"content"')) return undefined;
  try {
    return JSON.parse(output);
  } catch {
    return undefined;
  }
}

/**
 * Recognize an MCP / pi-style tool result (`{ content: [{type:"text"|"image",…}] }`),
 * given either as an object or as its JSON serialization. Returns the image and
 * text blocks when the result carries at least one image, otherwise `null` so
 * callers keep their existing rendering for text-only results.
 */
export function extractToolResultMedia(output: unknown): ToolResultMedia | null {
  const value = typeof output === "string" ? parseSerializedResult(output) : output;
  if (!isRecord(value) || !Array.isArray(value.content)) return null;

  const images: ToolResultImage[] = [];
  const texts: string[] = [];
  for (const block of value.content) {
    if (!isRecord(block)) continue;
    const image = toImage(block);
    if (image) {
      images.push(image);
    } else if (block.type === "text" && typeof block.text === "string" && block.text) {
      texts.push(block.text);
    }
  }
  return images.length > 0 ? { images, texts } : null;
}

/**
 * Pretty-print a value for the Parameters / Result cards, replacing long
 * base64 strings with a short size note so an inline image cannot blow the
 * card up to megabytes of text.
 */
export function stringifyForDisplay(value: unknown): string {
  try {
    const json = JSON.stringify(
      value,
      (_key, inner: unknown) =>
        typeof inner === "string" && looksLikeBase64(inner)
          ? `[base64 data, ${formatByteSize(estimateBase64Bytes(inner))}]`
          : inner,
      2,
    );
    return json ?? String(value);
  } catch {
    return String(value);
  }
}

/** Whether a text is small enough to hand to the syntax highlighter. */
export function shouldHighlight(text: string): boolean {
  return text.length <= MAX_HIGHLIGHT_CHARS;
}

export interface TextPreviewSlice {
  /** The part of the text to render. */
  visible: string;
  /** Characters not rendered. */
  hiddenChars: number;
  /** Whether "show more" can reveal more (false once the DOM ceiling is hit). */
  canShowMore: boolean;
}

/** Slice an oversized text for display, never exceeding {@link MAX_PREVIEW_CHARS}. */
export function sliceForPreview(text: string, limit: number): TextPreviewSlice {
  const effective = Math.max(0, Math.min(limit, MAX_PREVIEW_CHARS));
  if (text.length <= effective) {
    return { visible: text, hiddenChars: 0, canShowMore: false };
  }
  return {
    visible: text.slice(0, effective),
    hiddenChars: text.length - effective,
    canShowMore: effective < MAX_PREVIEW_CHARS,
  };
}

/** The next "show more" limit. */
export function nextPreviewLimit(current: number): number {
  return Math.min(MAX_PREVIEW_CHARS, current + PREVIEW_STEP_CHARS);
}
