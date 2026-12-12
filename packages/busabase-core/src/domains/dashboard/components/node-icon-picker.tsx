"use client";

// Self-contained node-avatar picker: a round trigger button showing the
// node's current icon (custom or type-default), which opens a Popover with an
// emoji grid + an "upload image" row. It follows the established agent-avatar
// picker pattern, combined into one component since `NodeSettingsDialog`'s
// General tab is this component's only caller (no second host needs the trigger
// and the popover content split apart).

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { NodeIcon } from "busabase-contract/types";
import { EmojiPicker, EmojiPickerSearch } from "kui/emoji-picker";
import { Popover, PopoverContent, PopoverTrigger } from "kui/popover";
import { cn } from "kui/utils";
import { ImageUp, Loader2, RotateCcw } from "lucide-react";
import { useState } from "react";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { resolveNodeIcon } from "../helpers/node-icons";
import { useNodeIconCropUpload } from "../hooks/use-node-icon-crop-upload";
import { LocalizedEmojiContent } from "./localized-emoji-content";

interface NodeIconPickerProps {
  orpc: BusabaseQueryUtils;
  nodeId: string;
  nodeType: string;
  icon: NodeIcon | null;
  onChange: (icon: NodeIcon | null) => void;
}

export function NodeIconPicker({ orpc, nodeId, nodeType, icon, onChange }: NodeIconPickerProps) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const t = messages.nodeSettings;
  const [open, setOpen] = useState(false);
  const { openWithIcon, openEmpty, dialog, isUploading, uploadingPreview } = useNodeIconCropUpload({
    orpc,
    nodeId,
    onUpload: (next) => {
      onChange(next);
      setOpen(false);
    },
  });

  const hasImage = icon?.type === "attachment";
  const resolved = resolveNodeIcon({ type: nodeType, icon });

  const handleUploadClick = () => {
    if (hasImage && icon) {
      openWithIcon(icon);
    } else {
      openEmpty();
    }
  };

  return (
    <>
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger asChild>
          <button
            aria-label={t.changeIcon}
            className="group relative flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted/40 text-2xl shadow-sm transition-all hover:ring-4 hover:ring-primary/20"
            title={t.changeIcon}
            type="button"
          >
            {resolved.kind === "image" ? (
              <img alt="" className="size-full object-cover" src={resolved.url} />
            ) : resolved.kind === "emoji" ? (
              <span aria-hidden="true">{resolved.value}</span>
            ) : resolved.kind === "type" ? (
              <resolved.Icon aria-hidden="true" className="size-6 text-muted-foreground" />
            ) : null}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-fit p-0">
          <div className="flex w-[272px] flex-col">
            <EmojiPicker
              locale={locale === "zh-CN" ? "zh" : locale === "zh-TW" ? "zh-hant" : locale}
              className={cn(
                "h-[220px] w-full rounded-none border-0 bg-transparent",
                "[&_[data-slot=emoji-picker-row]]:px-3",
                "[&_[data-slot=emoji-picker-emoji]]:size-8",
                "[&_[data-slot=emoji-picker-search-wrapper]]:mx-3",
                "[&_[data-slot=emoji-picker-search-wrapper]]:my-2",
                "[&_[data-slot=emoji-picker-search-wrapper]]:rounded-md",
                "[&_[data-slot=emoji-picker-search-wrapper]]:border",
                "[&_[data-slot=emoji-picker-search-wrapper]]:border-border/60",
                "[&_[data-slot=emoji-picker-search-wrapper]]:bg-background/40",
                "[&_[data-slot=emoji-picker-search-wrapper]]:px-2.5",
                "[&_[data-slot=emoji-picker-search-wrapper]]:h-8",
                "[&_[data-slot=emoji-picker-search]]:h-7",
                "[&_[data-slot=emoji-picker-search]]:py-0",
                "[&_[data-slot=emoji-picker-category-header]]:px-3",
              )}
              onEmojiSelect={({ emoji: selected }) => {
                onChange({ type: "emoji", value: selected });
                setOpen(false);
              }}
            >
              <EmojiPickerSearch placeholder={t.emojiSearchPlaceholder} />
              <LocalizedEmojiContent emptyLabel={t.emojiEmpty} />
            </EmojiPicker>

            <button
              className={cn(
                "flex items-center gap-2.5 border-t px-3 py-2 text-left transition-colors",
                "hover:bg-muted/60",
                isUploading && "pointer-events-none opacity-60",
              )}
              disabled={isUploading}
              onClick={handleUploadClick}
              type="button"
            >
              <span
                className={cn(
                  "relative flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-md",
                  uploadingPreview || hasImage
                    ? "ring-1 ring-border"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {uploadingPreview ? (
                  <>
                    <img
                      alt=""
                      className="absolute inset-0 size-full object-cover"
                      src={uploadingPreview}
                    />
                    <span className="absolute inset-0 flex items-center justify-center bg-black/45">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-white" />
                    </span>
                  </>
                ) : isUploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : hasImage && icon ? (
                  <img alt="" className="size-full object-cover" src={icon.url} />
                ) : (
                  <ImageUp className="h-3.5 w-3.5" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium text-xs leading-tight">{t.iconUploadLabel}</p>
                <p className="mt-0.5 text-[10px] text-muted-foreground leading-tight">
                  {t.iconUploadFormatHint}
                </p>
              </div>
            </button>

            {icon ? (
              <button
                className="flex items-center gap-2.5 border-t px-3 py-2 text-left transition-colors hover:bg-muted/60 disabled:pointer-events-none disabled:opacity-60"
                disabled={isUploading}
                onClick={() => {
                  onChange(null);
                  setOpen(false);
                }}
                type="button"
              >
                <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                  <RotateCcw className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-xs leading-tight">{t.restoreDefaultIcon}</p>
                  <p className="mt-0.5 text-[10px] text-muted-foreground leading-tight">
                    {t.restoreDefaultIconHint}
                  </p>
                </div>
              </button>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>

      {dialog}
    </>
  );
}
