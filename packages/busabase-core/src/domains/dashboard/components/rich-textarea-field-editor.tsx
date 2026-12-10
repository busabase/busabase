"use client";

import type { BaseFieldVO } from "busabase-contract/types";
import { Dialog, DialogHeader, DialogTitle } from "kui/dialog";
import { Eye, Maximize2 } from "lucide-react";
import { useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { fieldValueToString } from "../helpers/format";
import { FieldHelp } from "./field-help";
import { HtmlFieldPreview, MarkdownFieldPreview } from "./field-preview";
import { DialogContent } from "./localized-dialog-content";

export type RichTextareaField = {
  type: BaseFieldVO["type"];
  options?: {
    help?: BaseFieldVO["options"]["help"];
  };
};

interface RichTextareaFieldEditorProps {
  ariaDescribedBy?: string;
  dataAttributes?: Record<`data-${string}`, string>;
  field: RichTextareaField;
  inputId: string;
  label: string;
  onChange: (value: unknown) => void;
  value: unknown;
}

export function RichTextareaFieldEditor({
  ariaDescribedBy,
  dataAttributes,
  field,
  inputId,
  label,
  onChange,
  value,
}: RichTextareaFieldEditorProps) {
  const messages = useCoreI18n();
  const text = fieldValueToString(value);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const canPreview = field.type === "markdown" || field.type === "html";
  const isCodeLike = field.type === "code" || field.type === "json" || field.type === "yaml";

  const textarea = (className = "min-h-28", withId = true) => (
    <textarea
      {...(withId ? dataAttributes : undefined)}
      aria-describedby={withId ? ariaDescribedBy : `${inputId}-fullscreen-help`}
      aria-label={label}
      className={`${className} w-full resize-y rounded-md border border-border/70 bg-card px-2.5 py-2 font-mono text-sm leading-6 outline-none transition-colors focus:border-primary`}
      id={withId ? inputId : undefined}
      onChange={(event) => onChange(event.target.value)}
      spellCheck={!isCodeLike}
      value={text}
    />
  );

  const preview = () => {
    if (field.type === "markdown") {
      return (
        <div className="min-h-28 rounded-md border border-border/70 bg-card px-2.5 py-2">
          <MarkdownFieldPreview value={text} />
        </div>
      );
    }
    if (field.type === "html") {
      return (
        <div className="min-h-28 rounded-md border border-border/70 bg-card px-2.5 py-2">
          <HtmlFieldPreview value={text} />
        </div>
      );
    }
    return null;
  };

  return (
    <div className="min-w-0">
      {canPreview || isCodeLike ? (
        <div className="mb-1.5 flex items-center justify-end gap-1.5">
          {canPreview ? (
            <button
              aria-pressed={previewOpen}
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors ${
                previewOpen
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-border/70 bg-card text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
              onClick={() => setPreviewOpen((current) => !current)}
              type="button"
            >
              <Eye size={13} />
              {messages.recordView.preview}
            </button>
          ) : null}
          <button
            aria-label={messages.recordView.expandFullscreen}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border/70 bg-card text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            onClick={() => setFullscreenOpen(true)}
            title={messages.recordView.expandFullscreen}
            type="button"
          >
            <Maximize2 size={13} />
          </button>
        </div>
      ) : null}

      {previewOpen && canPreview ? preview() : textarea()}

      <Dialog onOpenChange={setFullscreenOpen} open={fullscreenOpen}>
        <DialogContent className="flex h-[90vh] max-h-[90vh] w-[95vw] max-w-[1040px] flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="shrink-0 border-b px-5 py-3 text-left">
            <DialogTitle className="text-sm font-medium">{label}</DialogTitle>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
            <FieldHelp help={field.options?.help} id={`${inputId}-fullscreen-help`} />
            {previewOpen && canPreview ? preview() : textarea("min-h-[58vh]", false)}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
