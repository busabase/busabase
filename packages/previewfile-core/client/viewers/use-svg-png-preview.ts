"use client";

import { useEffect, useState } from "react";
import { FileFetchService, FileSizeLimitError } from "../file-fetch";
import {
  rasterizeSvgToPng,
  SVG_PREVIEW_MAX_BYTES,
  SvgPreviewError,
  type SvgPreviewFailure,
} from "./svg-preview";

export interface SvgPngPreviewState {
  /** Object URL for the rasterized PNG, once ready. */
  pngUrl: string | null;
  width?: number;
  height?: number;
  loading: boolean;
  failure: SvgPreviewFailure | null;
}

/**
 * Fetch an SVG attachment and turn it into a PNG object URL.
 *
 * Shared by the embedded viewer and the dashboard's native asset preview so both
 * show the same thing: a bitmap that cannot execute script, even if the browser
 * later opens the image URL as a page. Callers own the layout and the fallback;
 * this owns fetching, rasterizing and revoking.
 */
export function useSvgPngPreview(fileUrl: string, fileSize?: number): SvgPngPreviewState {
  const [state, setState] = useState<SvgPngPreviewState & { fileUrl: string; fileSize?: number }>({
    fileUrl: "",
    pngUrl: null,
    loading: false,
    failure: null,
  });

  useEffect(() => {
    if (!fileUrl || (fileSize !== undefined && fileSize > SVG_PREVIEW_MAX_BYTES)) return;
    let cancelled = false;
    let pngUrl: string | null = null;
    setState({ fileUrl, fileSize, pngUrl: null, loading: true, failure: null });

    const loadPreview = async () => {
      try {
        const data = await FileFetchService.getInstance().fetchAsArrayBuffer(
          fileUrl,
          SVG_PREVIEW_MAX_BYTES,
        );
        if (cancelled) return;
        const preview = await rasterizeSvgToPng(data);
        if (cancelled) return;
        pngUrl = URL.createObjectURL(preview.blob);
        setState({
          fileUrl,
          fileSize,
          pngUrl,
          width: preview.width,
          height: preview.height,
          loading: false,
          failure: null,
        });
      } catch (cause: unknown) {
        if (cancelled) return;
        setState({
          fileUrl,
          fileSize,
          pngUrl: null,
          loading: false,
          failure:
            cause instanceof FileSizeLimitError
              ? "too-large"
              : cause instanceof SvgPreviewError
                ? cause.reason
                : "decode-failed",
        });
      }
    };
    void loadPreview();

    return () => {
      cancelled = true;
      if (pngUrl) URL.revokeObjectURL(pngUrl);
    };
  }, [fileUrl, fileSize]);

  if (!fileUrl) return { pngUrl: null, loading: false, failure: null };
  if (fileSize !== undefined && fileSize > SVG_PREVIEW_MAX_BYTES) {
    return { pngUrl: null, loading: false, failure: "too-large" };
  }
  if (state.fileUrl !== fileUrl || state.fileSize !== fileSize) {
    return { pngUrl: null, loading: true, failure: null };
  }
  return state;
}
