"use client";

import type { AcpToolCallBlock } from "@acp-ui/core/reduce";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "kui/collapsible";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleIcon,
  LoaderCircleIcon,
  SquareIcon,
  XCircleIcon,
} from "lucide-react";
import { useState } from "react";
import { AcpToolContentView } from "./content-view";
import { extractAcpSearchPresentation } from "./search-results";
import type { AcpToolCallViewProps } from "./slots";
import { parentToolCallId } from "./tool-parent";
import { type KuiToolState, kuiToolState } from "./tool-status";

const defaultStatusLabels: Record<KuiToolState, string> = {
  "input-streaming": "Pending",
  "input-available": "Running",
  "output-available": "Completed",
  "output-error": "Error",
};
const kindLabels: Record<NonNullable<AcpToolCallBlock["toolKind"]>, string> = {
  read: "Read",
  edit: "Edit",
  delete: "Delete",
  move: "Move",
  search: "Search",
  execute: "Shell",
  think: "Think",
  fetch: "Fetch",
  switch_mode: "Mode",
  other: "Tool",
};
export interface AcpToolDetailLabels {
  kinds?: Partial<Record<NonNullable<AcpToolCallBlock["toolKind"]>, string>>;
  command: string;
  path: string;
  query: string;
  pattern: string;
  url: string;
  input: string;
  output: string;
  error: string;
  raw: string;
  title: string;
  content: string;
  searchResults: string;
  structuredResult: string;
}
const defaultDetailLabels: AcpToolDetailLabels = {
  command: "Command",
  path: "Path",
  query: "Query",
  pattern: "Pattern",
  url: "URL",
  input: "Input",
  output: "Output",
  error: "Error",
  raw: "Raw",
  title: "Title",
  content: "Content",
  searchResults: "Search results",
  structuredResult: "Structured result — expand Raw to inspect.",
};
const previewLength = 240;
const inputFields = [
  ["command", "command"],
  ["cmd", "command"],
  ["script", "command"],
  ["file_path", "path"],
  ["path", "path"],
  ["query", "query"],
  ["pattern", "pattern"],
  ["url", "url"],
] as const;
const surfaceClass =
  "max-h-68 overflow-auto whitespace-pre-wrap break-words rounded-md border-0 bg-muted/40 px-3 py-2 font-mono text-xs leading-relaxed shadow-none";

/** Read only a bounded scalar preview; never stringify a closed tool's payload. */
function toolSummary(block: AcpToolCallBlock): string {
  const input = block.rawInput;
  if (typeof input === "string") return preview(input);
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const fields = input as Record<string, unknown>;
    for (const [key] of inputFields)
      if (typeof fields[key] === "string" && fields[key]) return preview(fields[key]);
  }
  return preview(block.title);
}
function preview(value: string): string {
  const bounded = value.slice(0, previewLength);
  return `${bounded.replace(/\s+/gu, " ").trim()}${value.length > previewLength ? "…" : ""}`;
}

/** A compact, closed row; opening it mounts the original native details on demand. */
export function AcpToolCallView({
  block,
  statusLabels,
  outcomeLabels,
  resolveResource,
  resourceLabels,
  detailLabels,
}: AcpToolCallViewProps) {
  const [open, setOpen] = useState(false);
  const state = kuiToolState(block.status);
  const statusLabel =
    block.outcome === "cancelled"
      ? (outcomeLabels?.cancelled ?? "Stopped")
      : block.outcome === "interrupted"
        ? (outcomeLabels?.interrupted ?? "Interrupted")
        : (statusLabels?.[state] ?? defaultStatusLabels[state]);
  const StatusIcon =
    block.outcome === "cancelled"
      ? SquareIcon
      : block.outcome === "interrupted"
        ? CircleAlertIcon
        : block.status === "in_progress"
          ? LoaderCircleIcon
          : block.status === "completed"
            ? CheckIcon
            : block.status === "failed"
              ? XCircleIcon
              : CircleIcon;
  const kind = block.toolKind ?? "other";
  const kindLabel = block.name
    ? preview(block.name)
    : (detailLabels?.kinds?.[kind] ?? kindLabels[kind]);
  const summary = toolSummary(block);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="group/tool-call not-prose w-full min-w-0 max-w-full"
      data-testid="acp-tool-call"
      data-tool-call-id={block.id}
      data-parent-tool-call-id={parentToolCallId(block)}
    >
      <CollapsibleTrigger
        data-testid="acp-tool-call-trigger"
        className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        <span
          data-testid="acp-tool-status"
          role="status"
          aria-label={statusLabel}
          title={statusLabel}
          className={`flex size-4 shrink-0 items-center justify-center ${block.status === "failed" && !block.outcome ? "text-destructive" : "text-muted-foreground"}`}
        >
          <StatusIcon
            aria-hidden="true"
            className={
              block.status === "in_progress" && !block.outcome
                ? "size-3 animate-spin motion-reduce:animate-none"
                : "size-3"
            }
          />
          <span className="sr-only">{statusLabel}</span>
        </span>
        <span
          data-testid="acp-tool-kind"
          className="max-w-24 shrink-0 truncate font-medium text-[13px] text-muted-foreground"
        >
          {kindLabel}
          {summary ? ":" : ""}
        </span>
        <span
          data-testid="acp-tool-summary"
          className="min-w-0 truncate font-mono text-[11px] text-muted-foreground/70"
        >
          {summary}
        </span>
        <ChevronDownIcon
          aria-hidden="true"
          className="size-3 shrink-0 text-muted-foreground/60 transition-transform group-data-[state=open]/tool-call:rotate-180 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      {open && (
        <CollapsibleContent
          data-testid="acp-tool-details"
          className="min-w-0 max-w-full space-y-3 py-2 pl-6 pr-1 text-sm [overflow-wrap:anywhere] [&_pre]:max-w-full [&_pre]:whitespace-pre-wrap [&_pre]:[overflow-wrap:anywhere]"
        >
          <ToolDetails
            block={block}
            resolveResource={resolveResource}
            resourceLabels={resourceLabels}
            detailLabels={detailLabels}
          />
        </CollapsibleContent>
      )}
    </Collapsible>
  );
}

function ToolDetails({
  block,
  resolveResource,
  resourceLabels,
  detailLabels,
}: AcpToolCallViewProps) {
  const labels = { ...defaultDetailLabels, ...detailLabels };
  const [rawOpen, setRawOpen] = useState(false);
  const hasContent = Boolean(block.content?.length);
  const hasInput = block.rawInput !== undefined;
  const hasOutput = block.rawOutput !== undefined;
  const isError = block.status === "failed";
  const input = inputDetail(block.rawInput, block.toolKind === "execute", labels);
  const output = outputText(block.rawOutput);
  const search = extractAcpSearchPresentation(block);
  const hasSearchResults = search.results.length > 0;
  return (
    <>
      {Boolean(block.locations?.length) && (
        <ul
          className="space-y-1 font-mono text-xs text-muted-foreground"
          data-testid="acp-tool-locations"
        >
          {block.locations?.map((location) => (
            <li key={`${location.path}:${location.line ?? ""}`}>
              {location.path}
              {location.line != null ? `:${location.line}` : ""}
            </li>
          ))}
        </ul>
      )}
      {input && <TextDetail label={input.label} testId="acp-tool-input" value={input.value} />}
      {hasSearchResults ? (
        <section data-testid="acp-search-results" className="min-w-0 space-y-2">
          <h4 className="font-medium text-[10px] text-muted-foreground uppercase tracking-wide">
            {labels.searchResults}
          </h4>
          {search?.query ? (
            <p className="break-words text-xs text-muted-foreground">{search.query}</p>
          ) : null}
          <ul className="min-w-0 space-y-3">
            {search?.results.map((result, index) => (
              <li key={`${result.url}:${index}`} className="min-w-0 space-y-0.5">
                <a
                  href={result.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="break-words font-medium text-primary underline"
                >
                  {result.title}
                </a>
                <p className="break-all font-mono text-[11px] text-muted-foreground">
                  {result.url}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        (hasContent || hasOutput) && (
          <section data-testid="acp-tool-output" className="min-w-0 space-y-1">
            <h4 className="font-medium text-[10px] text-muted-foreground uppercase tracking-wide">
              {isError ? labels.error : labels.output}
            </h4>
            {hasContent ? (
              <div className="min-w-0 space-y-2">
                {block.content?.map((content, index) => (
                  <AcpToolContentView
                    key={`${block.id}:${index}`}
                    content={content}
                    plainText={block.toolKind === "execute"}
                    resolveResource={resolveResource}
                    resourceLabels={resourceLabels}
                  />
                ))}
              </div>
            ) : output !== undefined ? (
              <pre className={`${surfaceClass}${isError ? " text-destructive" : ""}`}>
                {output === "" ? '""' : output}
              </pre>
            ) : (
              <p className="text-xs text-muted-foreground">{labels.structuredResult}</p>
            )}
          </section>
        )
      )}
      {(hasInput || hasOutput || hasContent || block.title) && (
        <details
          className="min-w-0 text-xs"
          data-testid="acp-tool-raw"
          open={rawOpen}
          onToggle={(event) => setRawOpen(event.currentTarget.open)}
        >
          <summary className="cursor-pointer text-muted-foreground">{labels.raw}</summary>
          {rawOpen && (
            <div className="mt-2 space-y-2">
              {block.title && <RawDetail label={labels.title} value={block.title} />}
              {hasInput && (
                <RawDetail
                  label={labels.input}
                  testId="acp-tool-raw-input"
                  value={block.rawInput}
                />
              )}
              {hasOutput && (
                <RawDetail
                  label={labels.output}
                  testId="acp-tool-raw-output"
                  value={block.rawOutput}
                />
              )}
              {hasContent && (
                <RawDetail
                  label={labels.content}
                  testId="acp-tool-raw-content"
                  value={block.content}
                />
              )}
            </div>
          )}
        </details>
      )}
    </>
  );
}

function inputDetail(
  value: unknown,
  shell: boolean,
  labels: AcpToolDetailLabels,
): { label: string; value: string } | undefined {
  const scalar = scalarText(value);
  if (scalar !== undefined)
    return {
      label: shell && typeof value === "string" ? labels.command : labels.input,
      value: scalar,
    };
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const fields = value as Record<string, unknown>;
  for (const [key, label] of inputFields)
    if (typeof fields[key] === "string") return { label: labels[label], value: fields[key] };
  return undefined;
}

function scalarText(value: unknown): string | undefined {
  return value === null || typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : typeof value === "string"
      ? value
      : undefined;
}

/** Prefer actual terminal/result text; preserve the full envelope in the secondary Raw view. */
function outputText(value: unknown, depth = 0): string | undefined {
  const scalar = scalarText(value);
  if (scalar !== undefined) return scalar;
  if (!value || typeof value !== "object" || Array.isArray(value) || depth > 1) return undefined;
  const fields = value as Record<string, unknown>;
  if (typeof fields.stdout === "string" || typeof fields.stderr === "string")
    return [fields.stdout, fields.stderr]
      .filter((part) => typeof part === "string" && part)
      .join("\n");
  if (typeof fields.message === "string" && typeof fields.code === "string")
    return `${fields.code}: ${fields.message}`;
  for (const key of ["output", "result", "content", "text", "message", "error"])
    if (Object.hasOwn(fields, key)) {
      const text = outputText(fields[key], depth + 1);
      if (text !== undefined) return text;
    }
  return typeof fields.code === "string" ? fields.code : undefined;
}

function TextDetail({ label, testId, value }: { label: string; testId: string; value: string }) {
  return (
    <section data-testid={testId} className="min-w-0 space-y-1">
      <h4 className="font-medium text-[10px] text-muted-foreground uppercase tracking-wide">
        {label}
      </h4>
      <pre className={surfaceClass}>{value === "" ? '""' : value}</pre>
    </section>
  );
}

function RawDetail({ label, testId, value }: { label: string; testId?: string; value: unknown }) {
  return (
    <div data-testid={testId} className="min-w-0 space-y-1">
      <h4 className="font-medium text-xs text-muted-foreground">{label}</h4>
      <pre className="max-h-68 overflow-auto whitespace-pre-wrap break-words border-0 font-mono text-xs shadow-none">
        {describeRaw(value)}
      </pre>
    </div>
  );
}

function describeRaw(value: unknown): string {
  if (typeof value === "string") return value === "" ? '""' : value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}
