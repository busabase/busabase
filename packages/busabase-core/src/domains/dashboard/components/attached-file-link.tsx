import { buildAssetContentUrl, buildAssetDownloadUrl } from "../../assets/utils/asset-content-url";
import { type AttachmentFileKind, attachmentFileType } from "../utils/attachment-file-type";
import { AttachmentFileIcon } from "./attachment-file-icon";

/** What a browser shows by itself. Anything it is not sure about, it decides. */
const OPENS_IN_BROWSER: ReadonlySet<AttachmentFileKind> = new Set([
  "audio",
  "file",
  "image",
  "pdf",
  "video",
]);

/** A file that goes along with a task or a comment: opened where that works, otherwise saved. */
export function AttachedFileLink({ assetId, name }: { assetId: string; name: string }) {
  const { kind } = attachmentFileType(name, "");
  const href = OPENS_IN_BROWSER.has(kind)
    ? buildAssetContentUrl(assetId)
    : buildAssetDownloadUrl(assetId);
  return (
    <a
      className="no-underline! inline-flex max-w-full items-center gap-2 rounded-md border border-border/70 bg-card py-1 pr-2.5 pl-2 align-middle font-medium text-foreground text-xs hover:bg-muted/60"
      data-attached-file={assetId}
      href={href}
      rel="noreferrer"
      target="_blank"
      title={name}
    >
      <AttachmentFileIcon fileName={name} mimeType="" size={20} />
      <span className="min-w-0 truncate">{name}</span>
    </a>
  );
}
