"use client";

import { Button } from "kui/button";
import { FileFetchService } from "previewfile-core/client/file-fetch";
import { detectFileType, FileType } from "previewfile-core/utils/file-types";
import { Component, type ReactNode, useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { AssetMediaPreview } from "./assets";
import { AttachmentHtmlViewer } from "./attachment-html-viewer";
import type { HostFileViewerFile } from "./file-viewer-slot";

interface AttachmentPreviewBoundaryProps {
  children: ReactNode;
  fallback: ReactNode;
}

/** React requires a class to catch descendant render and lazy-import failures. */
class AttachmentPreviewBoundary extends Component<
  AttachmentPreviewBoundaryProps,
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function AttachmentPreviewFailure({ onRetry }: { onRetry: () => void }) {
  const messages = useCoreI18n();
  return (
    <div
      className="grid h-full place-items-center overflow-auto p-4"
      data-testid="attachment-preview-error"
      role="alert"
    >
      <div className="flex max-w-md flex-col items-center gap-3 text-center">
        <p className="font-medium text-foreground">{messages.nodeDetail.filePreviewUnavailable}</p>
        <p className="text-muted-foreground text-sm">
          {messages.nodeDetail.filePreviewRecoveryHint}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button onClick={onRetry} type="button" variant="secondary">
            {messages.nodeDetail.filePreviewRetry}
          </Button>
          <Button onClick={() => window.location.reload()} type="button" variant="outline">
            {messages.nodeDetail.filePreviewRefreshPage}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Keep failed preview code inside the dialog, including its outer lazy import. */
export function AttachmentViewer({ file }: { file: HostFileViewerFile }) {
  const [attempt, setAttempt] = useState(0);
  return (
    <AttachmentPreviewBoundary
      fallback={
        <AttachmentPreviewFailure
          onRetry={() => {
            FileFetchService.getInstance().clearUrl(file.url);
            setAttempt((current) => current + 1);
          }}
        />
      }
      key={JSON.stringify([file.url, file.name, file.mimeType, file.size, attempt])}
    >
      <AttachmentViewerContent file={file} />
    </AttachmentPreviewBoundary>
  );
}

function AttachmentViewerContent({ file }: { file: HostFileViewerFile }) {
  const html =
    /\.html?$/i.test(file.name) ||
    (detectFileType({ fileName: file.name, mimeType: "" }) === FileType.UNSUPPORTED &&
      file.mimeType.split(";", 1)[0]?.trim().toLowerCase() === "text/html");
  return (
    <div
      className="h-full min-h-0 min-w-0 overflow-hidden bg-background"
      data-previewfile-type={detectFileType({ fileName: file.name, mimeType: file.mimeType })}
    >
      {html ? (
        <AttachmentHtmlViewer
          key={JSON.stringify([file.url, file.name, file.mimeType, file.size])}
          file={file}
        />
      ) : (
        <AssetMediaPreview
          viewerScope="attachment"
          mediaClassName="h-full max-h-full w-full object-contain"
          mimeType={file.mimeType}
          name={file.name}
          size={file.size}
          url={file.url}
        />
      )}
    </div>
  );
}
