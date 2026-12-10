/**
 * Rasterize an SVG attachment into a PNG before it reaches an `<img>`.
 *
 * Why not show the SVG itself: stored attachments are served with
 * `Content-Disposition: attachment` and `application/octet-stream` (see
 * `openlib/storage/user-content-headers.ts`), because an SVG is a *document*: an
 * `<img>` is harmless, but any browser affordance that opens the image URL as a
 * page ("open image in new tab", drag to the tab strip) turns it back into a
 * script-capable document in the app's origin.
 *
 * Rendering to PNG removes that possibility instead of relying on every caller
 * to avoid it: pixels cannot execute anything, however they are opened. The SVG
 * is only ever decoded in image mode, which never runs script.
 */

/** Above this, the browser would spend too much memory for a preview. */
export const SVG_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;

/** Largest rendered edge. Larger SVGs are scaled down to stay within the budget. */
export const SVG_PREVIEW_MAX_EDGE = 4096;

/** Small previews are enlarged enough to stay sharp when shown in a panel. */
const SVG_PREVIEW_MIN_EDGE = 1024;
/** Render at least at 2x when the maximum edge allows it. */
const SVG_PREVIEW_MIN_SCALE = 2;

export type SvgPreviewFailure = "too-large" | "decode-failed";

export class SvgPreviewError extends Error {
  constructor(readonly reason: SvgPreviewFailure) {
    super(reason === "too-large" ? "SVG is too large to preview" : "SVG could not be rendered");
    this.name = "SvgPreviewError";
  }
}

const mimeOf = (mimeType?: string | null): string =>
  (mimeType ?? "").split(";")[0].trim().toLowerCase();

/**
 * Whether this file should go through the SVG rasterizer instead of being
 * handed to `<img src>` directly.
 *
 * The extension is checked as well as the MIME type: Drive stores some SVG
 * uploads as `text/plain`, so the type alone would miss them.
 */
export const isSvgPreviewTarget = (fileName: string, mimeType?: string | null): boolean =>
  mimeOf(mimeType) === "image/svg+xml" || /\.svgz?$/i.test(fileName);

const loadImage = (url: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new SvgPreviewError("decode-failed"));
    image.src = url;
  });

const canvasToPng = (canvas: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new SvgPreviewError("decode-failed"));
    }, "image/png");
  });

export interface SvgPreviewResult {
  blob: Blob;
  width: number;
  height: number;
}

export function previewCanvasSize(width: number, height: number) {
  const longestEdge = Math.max(width, height);
  const scale = Math.min(
    SVG_PREVIEW_MAX_EDGE / longestEdge,
    Math.max(SVG_PREVIEW_MIN_SCALE, SVG_PREVIEW_MIN_EDGE / longestEdge),
  );
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Decode SVG bytes and return PNG bytes. Throws {@link SvgPreviewError}. */
export async function rasterizeSvgToPng(bytes: ArrayBuffer): Promise<SvgPreviewResult> {
  if (bytes.byteLength > SVG_PREVIEW_MAX_BYTES) throw new SvgPreviewError("too-large");

  const sourceUrl = URL.createObjectURL(new Blob([bytes], { type: "image/svg+xml" }));
  try {
    const image = await loadImage(sourceUrl);
    const width = image.naturalWidth || 300;
    const height = image.naturalHeight || 150;
    const previewSize = previewCanvasSize(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = previewSize.width;
    canvas.height = previewSize.height;

    const context = canvas.getContext("2d");
    if (!context) throw new SvgPreviewError("decode-failed");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    return { blob: await canvasToPng(canvas), width, height };
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}
