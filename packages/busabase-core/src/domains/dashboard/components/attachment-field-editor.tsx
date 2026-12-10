"use client";

import type { BaseFieldVO } from "busabase-contract/types";
import { Paperclip, X } from "lucide-react";
import { fmt, useCoreI18n } from "../../../i18n";
import { getAttachmentRefs, getSafeAttachmentUrl } from "../helpers/field";
import { formatAttachmentSize } from "../helpers/format";
import { type FieldFileUploader, useFieldFileUpload } from "../hooks/use-field-file-upload";

type AttachmentFieldOptions = NonNullable<BaseFieldVO["options"]["attachment"]>;

export type AttachmentField = {
  options: {
    attachment?: AttachmentFieldOptions;
  };
};

interface AttachmentFieldEditorProps {
  ariaDescribedBy?: string;
  dataAttributes?: Record<`data-${string}`, string>;
  field: AttachmentField;
  inputId: string;
  label: string;
  onChange: (value: unknown) => void;
  onUploadAttachment?: FieldFileUploader;
  value: unknown;
}

export function AttachmentFieldEditor({
  ariaDescribedBy,
  dataAttributes,
  field,
  inputId,
  label,
  onChange,
  onUploadAttachment,
  value,
}: AttachmentFieldEditorProps) {
  const messages = useCoreI18n();
  const attachments = getAttachmentRefs(value);
  const upload = useFieldFileUpload(field, onUploadAttachment);

  const handleFiles = (fileList: FileList | null) =>
    upload.upload(fileList, (uploaded) =>
      onChange(upload.merge(attachments, uploaded, (existing, added) => [...existing, ...added])),
    );

  return (
    <div className="grid gap-2">
      <label
        className="relative inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-md border border-border/70 border-dashed bg-card px-3 py-1.5 text-sm transition-colors hover:bg-accent"
        htmlFor={inputId}
      >
        <Paperclip size={14} />
        {upload.label}
        <input
          {...dataAttributes}
          accept={upload.accept}
          aria-describedby={ariaDescribedBy}
          aria-label={label}
          className="sr-only"
          disabled={upload.isUploading || !upload.canUpload}
          id={inputId}
          multiple={upload.multiple}
          onChange={(event) => {
            void handleFiles(event.currentTarget.files);
            event.currentTarget.value = "";
          }}
          type="file"
        />
      </label>
      {upload.uploadError ? <p className="text-destructive text-xs">{upload.uploadError}</p> : null}
      {attachments.length > 0 ? (
        <ul className="grid gap-1">
          {attachments.map((item) => {
            const safeUrl = getSafeAttachmentUrl(item);
            return (
              <li
                className="flex items-center gap-2 rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 text-sm"
                key={item.id}
              >
                <Paperclip className="shrink-0 text-muted-foreground" size={13} />
                {safeUrl ? (
                  <a
                    className="min-w-0 flex-1 truncate text-primary underline-offset-2 hover:underline"
                    href={safeUrl}
                    rel="noreferrer"
                    target="_blank"
                    title={item.fileName}
                  >
                    {item.fileName}
                  </a>
                ) : (
                  <span className="min-w-0 flex-1 truncate text-foreground" title={item.fileName}>
                    {item.fileName}
                  </span>
                )}
                {formatAttachmentSize(item.size) ? (
                  <span className="shrink-0 text-muted-foreground text-xs">
                    {formatAttachmentSize(item.size)}
                  </span>
                ) : null}
                <button
                  aria-label={fmt(messages.recordView.remove, { name: item.fileName })}
                  className="shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => onChange(attachments.filter((entry) => entry.id !== item.id))}
                  type="button"
                >
                  <X size={13} />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
