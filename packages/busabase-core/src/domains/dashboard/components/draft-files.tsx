"use client";

import { Paperclip, RotateCcw, X } from "lucide-react";
import { useRef } from "react";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { attachedFileMessages } from "../../../i18n/attached-files";
import { presentCoreError } from "../../../i18n/localize-error";
import { buildAssetContentUrl } from "../../assets/utils/asset-content-url";
import { formatAttachmentSize } from "../helpers/format";
import type { DraftFiles } from "../hooks/use-draft-files";
import { AttachmentFileIcon } from "./attachment-file-icon";

/** Picks files. Nothing is shown to somebody who may not add any. */
export function AttachFilesButton({
  draft,
  withLabel = false,
}: {
  draft: DraftFiles;
  /** Says what it does, where there is room for it. */
  withLabel?: boolean;
}) {
  const copy = attachedFileMessages[useCoreLocale()];
  const inputRef = useRef<HTMLInputElement>(null);
  if (!draft.canAttach) return null;
  return (
    <>
      <input
        className="hidden"
        data-attach-files=""
        multiple
        onChange={(event) => {
          draft.add(event.target.files ?? []);
          // The same file can be picked again after it was taken out.
          event.target.value = "";
        }}
        ref={inputRef}
        type="file"
      />
      <button
        aria-label={copy.attach}
        className="inline-flex items-center gap-1.5 rounded-md p-1.5 text-muted-foreground text-sm transition-colors hover:bg-muted/60 hover:text-foreground"
        onClick={() => inputRef.current?.click()}
        title={copy.attachHint}
        type="button"
      >
        <Paperclip aria-hidden size={16} />
        {withLabel ? copy.attach : null}
      </button>
    </>
  );
}

/** The files that will go along, each with how far it is. */
export function DraftFileList({ draft }: { draft: DraftFiles }) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const copy = attachedFileMessages[locale];
  if (draft.files.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" data-draft-files="">
      {draft.files.map((file) => {
        const { assetId, error, key, name, progress, size, source } = file;
        const state = error
          ? presentCoreError(messages, locale, error, copy.failed)
          : assetId
            ? formatAttachmentSize(size ?? 0)
            : progress === null
              ? copy.uploading
              : fmt(copy.uploadingPercent, { percent: progress });
        return (
          <li
            className={`flex max-w-full items-center gap-2 rounded-md border bg-card py-1 pr-1 pl-2 text-xs ${error ? "border-destructive/50" : "border-border/70"}`}
            key={key}
          >
            {assetId && file.isPicture ? (
              <img
                alt=""
                className="size-6 shrink-0 rounded object-cover"
                src={buildAssetContentUrl(assetId)}
              />
            ) : (
              <AttachmentFileIcon fileName={name} mimeType={source?.type ?? ""} size={20} />
            )}
            <span className="min-w-0 max-w-56 truncate" title={name}>
              {name}
            </span>
            {state ? (
              <span
                aria-live="polite"
                className={error ? "text-destructive" : "shrink-0 text-muted-foreground"}
              >
                {state}
              </span>
            ) : null}
            {error && source ? (
              <button
                aria-label={fmt(copy.retry, { name })}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={() => draft.retry(file)}
                title={fmt(copy.retry, { name })}
                type="button"
              >
                <RotateCcw aria-hidden size={12} />
              </button>
            ) : null}
            <button
              aria-label={fmt(copy.remove, { name })}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => draft.remove(key)}
              title={fmt(copy.remove, { name })}
              type="button"
            >
              <X aria-hidden size={12} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Over the box while files are held above it. */
export function DropFilesHint({ draft }: { draft: DraftFiles }) {
  const copy = attachedFileMessages[useCoreLocale()];
  if (!draft.isOver) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-md border-2 border-primary border-dashed bg-card/90 font-medium text-primary text-sm">
      {copy.drop}
    </div>
  );
}
