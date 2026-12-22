"use client";

import { Button } from "kui/button";
import { Input } from "kui/input";
import { ChevronDown, ChevronUp, LayoutGrid, List } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from "react";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { recordReadingMessages } from "../../../i18n/record-reading";
import { attachmentFileType } from "../utils/attachment-file-type";
import { AttachmentFileList } from "./attachment-file-list";
import type { AttachmentPreviewEntry } from "./attachment-preview-dialog";

interface RecordAttachmentsProps {
  heading?: ReactNode;
  entries: AttachmentPreviewEntry[];
  onSelect: ComponentProps<typeof AttachmentFileList>["onSelect"];
}

/**
 * How many files a record's file field shows before it folds the rest away and
 * offers a search box. Shared by the attachment and drive fields.
 */
export const RECORD_FILES_LIST_LIMIT = 6;

/** A record file field's heading: its label and how many files it holds. */
export function RecordFilesHeading({
  heading,
  count,
  kind,
}: {
  heading?: ReactNode;
  count: number;
  /** The one file type every file shares, when they all share one. */
  kind?: ReactNode;
}) {
  const messages = useCoreI18n();
  return (
    <div className="flex min-w-0 flex-auto flex-wrap items-center gap-1.5">
      {heading ?? messages.nodeDetail.files}
      <span className="text-muted-foreground text-sm tabular-nums">
        · {count} {kind}
      </span>
    </div>
  );
}

/** Search a record file field's files by name. */
export function RecordFilesSearch({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const copy = recordReadingMessages[useCoreLocale()];
  return (
    <Input
      type="search"
      aria-label={copy.search}
      className="mr-1 h-8 w-full text-sm @lg/record:w-52"
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      placeholder={copy.search}
    />
  );
}

/** Count the tracks that actually fit in the record, including when its audit rail resizes. */
const useGridColumns = (grid: boolean) => {
  const container = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(2);
  useEffect(() => {
    const list = container.current?.querySelector("ul");
    if (!grid || !list) return;
    const measure = () => {
      const tracks = getComputedStyle(list).gridTemplateColumns;
      if (tracks && tracks !== "none") setColumns(tracks.split(" ").length);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [grid]);
  return { columns, container };
};

export function RecordAttachments({ heading, entries, onSelect }: RecordAttachmentsProps) {
  const messages = useCoreI18n();
  const copy = recordReadingMessages[useCoreLocale()];
  const [view, setView] = useState<"grid" | "list" | null>(null);
  const [query, setQuery] = useState("");
  const [fileType, setFileType] = useState("");
  const [expanded, setExpanded] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const types = new Map<string, number>();
  const search = query.trim().toLowerCase();
  let imagesOnly = true;
  const matches = entries.filter(({ item }) => {
    const { label, kind } = attachmentFileType(item.fileName, item.mimeType);
    if (kind !== "image") imagesOnly = false;
    types.set(label, (types.get(label) ?? 0) + 1);
    return (!fileType || label === fileType) && item.fileName.toLowerCase().includes(search);
  });
  const mode = view ?? (imagesOnly ? "grid" : "list");
  const grid = mode === "grid";
  const { columns, container } = useGridColumns(grid);
  const limit = grid ? columns * 2 : RECORD_FILES_LIST_LIMIT;
  const collapsible = !search && !fileType && entries.length > limit;
  const visible = collapsible && !expanded ? matches.slice(0, limit) : matches;
  const collapse = () => {
    setExpanded(false);
    top.current?.scrollIntoView?.({ block: "nearest" });
    top.current?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={container}
      className="w-full min-w-0 space-y-2"
      data-attachment-preview
      data-attachment-presentation={mode}
      data-attachment-count={entries.length}
      data-attachment-visible-count={visible.length}
    >
      <div ref={top} tabIndex={-1} className="flex flex-wrap items-center gap-2 outline-none">
        <RecordFilesHeading
          heading={heading}
          count={entries.length}
          kind={types.size === 1 ? types.keys().next().value : null}
        />
        {collapsible && expanded && (
          <Button onClick={collapse} type="button" variant="ghost" size="sm">
            <ChevronUp aria-hidden className="size-4" />
            {messages.shell.collapse}
          </Button>
        )}
        <div className="flex gap-0.5 rounded-md border border-border/60 p-0.5">
          {(["grid", "list"] as const).map((option) => (
            <Button
              aria-label={copy[option]}
              aria-pressed={option === mode}
              key={option}
              onClick={() => setView(option)}
              size="icon-sm"
              title={copy[option]}
              type="button"
              variant={option === mode ? "secondary" : "ghost"}
            >
              {option === "grid" ? (
                <LayoutGrid aria-hidden className="size-4" />
              ) : (
                <List aria-hidden className="size-4" />
              )}
            </Button>
          ))}
        </div>
      </div>
      {(entries.length > RECORD_FILES_LIST_LIMIT || types.size > 1 || search || fileType) && (
        <div className="flex flex-wrap items-center gap-1">
          {(entries.length > RECORD_FILES_LIST_LIMIT || search) && (
            <RecordFilesSearch value={query} onChange={setQuery} />
          )}
          {(types.size > 1 || fileType) &&
            ["", ...types.keys()].map((type) => (
              <Button
                aria-pressed={type === fileType}
                className="h-7 px-2 text-xs tabular-nums"
                key={type}
                onClick={() => setFileType(type)}
                type="button"
                variant={type === fileType ? "secondary" : "ghost"}
              >
                {type ? `${type} · ${types.get(type)}` : copy.all}
              </Button>
            ))}
        </div>
      )}
      <AttachmentFileList
        className={
          grid ? "grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))]" : "grid-cols-1"
        }
        entries={visible}
        detailView={mode}
        onSelect={onSelect}
        showActions
      />
      {visible.length === 0 && (
        <p className="py-3 text-muted-foreground text-sm" role="status">
          {messages.search.noMatchesTitle}
        </p>
      )}
      {collapsible && (
        <Button
          aria-expanded={expanded}
          className="w-full text-muted-foreground"
          data-attachment-toggle
          onClick={expanded ? collapse : () => setExpanded(true)}
          size="sm"
          type="button"
          variant="ghost"
        >
          {expanded ? (
            <ChevronUp aria-hidden className="size-4" />
          ) : (
            <ChevronDown aria-hidden className="size-4" />
          )}
          {expanded ? messages.shell.collapse : fmt(copy.showAll, { count: entries.length })}
        </Button>
      )}
    </div>
  );
}
