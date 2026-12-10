"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { CodeBlock } from "kui/ai-elements/code-block";
import { Button } from "kui/button";
import { Download } from "lucide-react";
import { isSvgPreviewTarget } from "previewfile-core/client/svg-preview";
import { useEffect } from "react";
import { fmt, useCoreI18n } from "../../../i18n";
import {
  useAssetContentUrlResolver,
  useAssetDownloadUrlBuilder,
} from "../../assets/hooks/asset-content-url-context";
import {
  FILE_NODE_TEXT_PREVIEW_MAX_LINES,
  type FileNodeTextAsset,
  type FileNodeTextKind,
  fileNodeTextContent,
  fileNodeTextKind,
} from "../helpers/file-node-text";
import { AssetMediaPreview, useAssetHostViewer } from "./assets";
import { MarkdownFieldPreview } from "./field-preview";
import { guessFileTreeLanguage } from "./file-tree-browser";
import type { HostFileViewerFile } from "./file-viewer-slot";
import {
  FullscreenPreviewSurface,
  PreviewFullscreenButton,
  type PreviewFullscreenState,
} from "./preview-fullscreen";
import { FileContentSkeleton } from "./skeletons";

export function isFileFullscreenMime(mimeType: string, name = "") {
  return (
    isSvgPreviewTarget(name, mimeType) ||
    mimeType.startsWith("image/") ||
    mimeType.startsWith("video/") ||
    mimeType === "application/pdf"
  );
}

/**
 * Saves a File node's asset under its own name: the same request a Drive's
 * download makes, which the raw-content route answers with an attachment (a
 * browser ignores `download` once a response redirects to another origin).
 * Every preview of a File node needs it, whatever the viewer that draws the
 * file: PDFs, documents, audio and a video the browser cannot play have no
 * other way out.
 */
export function FileDownloadButton({ assetId, fileName }: { assetId: string; fileName: string }) {
  const label = useCoreI18n().nodeDetail.downloadFile;
  const buildDownloadUrl = useAssetDownloadUrlBuilder();
  return (
    <Button asChild size="icon-sm" title={label} variant="outline">
      <a aria-label={label} download={fileName} href={buildDownloadUrl(assetId, fileName)}>
        <Download aria-hidden className="size-3.5" />
      </a>
    </Button>
  );
}

/** Native media that can go fullscreen, plus anything a host viewer renders. */
export function useFileFullscreenAvailable(file: HostFileViewerFile | null) {
  const hostViewer = useAssetHostViewer(file);
  return Boolean(file && (isFileFullscreenMime(file.mimeType, file.name) || hostViewer));
}

/** The File node's asset, when its text may be shown instead of an "Open file" link. */
export interface FilePreviewTextSource {
  orpc: BusabaseQueryUtils;
  asset: FileNodeTextAsset & { id: string };
}

type FilePreviewText = { kind: FileNodeTextKind; content: string };

interface FilePreviewSurfaceProps {
  /** The File node's asset, to offer its download in the toolbar (`showToolbar`). */
  assetId?: string;
  fullscreenState: PreviewFullscreenState;
  mimeType: string;
  name: string;
  size?: number;
  showToolbar?: boolean;
  /** Lets a text File node render its Markdown or code, as a Drive does. */
  textSource?: FilePreviewTextSource;
  url: string;
}

/**
 * A text File node's surface: reads the Markdown or code once on the server and
 * shows it the way a Drive file tree does. Anything it cannot show whole — too
 * long, not UTF-8, a failed read — falls back to the media preview / "Open
 * file" link. Mounted only for text files, so other surfaces need no query
 * client.
 */
function TextFilePreviewSurface({
  kind,
  source,
  ...props
}: FilePreviewSurfaceProps & { kind: FileNodeTextKind; source: FilePreviewTextSource }) {
  const query = useQuery({
    ...source.orpc.assets.readTextLines.queryOptions({
      input: { assetId: source.asset.id, startLine: 1, endLine: FILE_NODE_TEXT_PREVIEW_MAX_LINES },
    }),
    retry: false,
  });
  const content = query.data ? fileNodeTextContent(query.data) : null;
  return (
    <FilePreviewFrame
      {...props}
      hostViewer={false}
      text={content === null ? null : { kind, content }}
      textLoading={query.isLoading}
    />
  );
}

/**
 * Shared File media surface for the detail page and Side Panel. Fullscreen
 * changes classes on this container only, keeping the media element mounted so
 * images, video playback position, and PDF document state survive the round trip.
 */
export function FilePreviewSurface(props: FilePreviewSurfaceProps) {
  const resolveAssetUrl = useAssetContentUrlResolver();
  const { mimeType, name, textSource } = props;
  const assetId = props.assetId ?? textSource?.asset.id;
  const url = assetId && resolveAssetUrl ? resolveAssetUrl(assetId) : props.url;
  const resolvedProps = { ...props, size: props.size ?? textSource?.asset.size, url };
  const hostViewer = useAssetHostViewer({ mimeType, name, url });
  // A host viewer claiming the file (e.g. a CSV as a table) goes first.
  const textKind = textSource && !hostViewer ? fileNodeTextKind(textSource.asset) : null;
  if (textSource && textKind) {
    return <TextFilePreviewSurface {...resolvedProps} kind={textKind} source={textSource} />;
  }
  return (
    <FilePreviewFrame
      {...resolvedProps}
      hostViewer={Boolean(hostViewer)}
      text={null}
      textLoading={false}
    />
  );
}

function FilePreviewFrame({
  assetId,
  fullscreenState,
  hostViewer,
  mimeType,
  name,
  size,
  showToolbar = false,
  text,
  textLoading,
  url,
}: FilePreviewSurfaceProps & {
  hostViewer: boolean;
  text: FilePreviewText | null;
  textLoading: boolean;
}) {
  const messages = useCoreI18n();
  const fullscreenAvailable = isFileFullscreenMime(mimeType, name) || hostViewer;
  // PDFs, host-rendered documents and text bring their own scrolling, so they
  // take the whole frame instead of sitting in the padded media card.
  const fillsFrame = mimeType === "application/pdf" || hostViewer || textLoading || Boolean(text);
  const effectiveFullscreenState = {
    ...fullscreenState,
    fullscreen: fullscreenAvailable && fullscreenState.fullscreen,
  };

  useEffect(() => {
    if (!fullscreenAvailable && fullscreenState.fullscreen) {
      fullscreenState.setFullscreen(false);
    }
  }, [fullscreenAvailable, fullscreenState.fullscreen, fullscreenState.setFullscreen]);

  return (
    <FullscreenPreviewSurface
      aria-label={fmt(messages.richNodes.previewFrame, { name })}
      bodyClassName={
        effectiveFullscreenState.fullscreen || fillsFrame
          ? "bg-background p-0"
          : "bg-background p-4 md:p-6"
      }
      data-file-fullscreen={effectiveFullscreenState.fullscreen ? "true" : "false"}
      data-file-preview=""
      exitLabel={messages.airapp.exitFullscreen}
      fullscreenState={effectiveFullscreenState}
      toolbar={
        showToolbar ? (
          <div className="flex min-h-11 items-center justify-between gap-2 border-border/60 border-b px-4 py-2">
            <span className="min-w-0 truncate font-medium text-muted-foreground text-xs">
              {name}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {assetId ? <FileDownloadButton assetId={assetId} fileName={name} /> : null}
              <PreviewFullscreenButton
                available={fullscreenAvailable}
                fullscreenState={fullscreenState}
                label={messages.airapp.enterFullscreen}
              />
            </div>
          </div>
        ) : null
      }
    >
      {textLoading ? (
        <FileContentSkeleton />
      ) : text ? (
        // Rendered as a Drive file tree renders the same file.
        <div className="h-full min-h-0 w-full overflow-auto" data-file-text-preview={text.kind}>
          {text.kind === "markdown" ? (
            <div className="mx-auto w-full max-w-4xl p-4 md:p-6">
              <MarkdownFieldPreview value={text.content} />
            </div>
          ) : (
            <CodeBlock
              className="min-h-full !rounded-none !border-0 !bg-transparent"
              code={text.content}
              language={guessFileTreeLanguage(name)}
              showLineNumbers
            />
          )}
        </div>
      ) : (
        <div
          className={
            effectiveFullscreenState.fullscreen || fillsFrame
              ? "grid h-full min-h-0 w-full place-items-center overflow-hidden bg-background"
              : "mx-auto grid h-full min-h-[320px] max-w-5xl place-items-center overflow-hidden rounded-md border bg-muted"
          }
          data-file-media-frame=""
        >
          <AssetMediaPreview
            mediaClassName={
              effectiveFullscreenState.fullscreen
                ? "h-full max-h-full w-full border-0 object-contain"
                : fillsFrame
                  ? "h-full max-h-full w-full border-0"
                  : "max-h-[65vh] w-full border-0 object-contain"
            }
            mimeType={mimeType}
            name={name}
            size={size}
            url={url}
            viewerOptions={
              mimeType === "application/pdf"
                ? { fitToContainer: true, pdfScrollMode: "continuous" }
                : undefined
            }
          />
        </div>
      )}
    </FullscreenPreviewSurface>
  );
}
