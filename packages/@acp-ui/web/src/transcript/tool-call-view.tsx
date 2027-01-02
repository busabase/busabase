"use client";

import type { AcpToolCallBlock } from "@acp-ui/core/reduce";
import { type ReactNode, useMemo } from "react";
import { ChatUiProvider } from "../chat/labels";
import { chatToolBody } from "../chat/tool-bodies";
import { ChatToolInputCard } from "../chat/tool-cards";
import { ChatToolDetails } from "../chat/tool-details";
import { type ChatToolStatus, readCommand } from "../chat/tool-fields";
import { ChatToolRow } from "../chat/tool-row";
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
/** What still fits on one line of a phone-width chat. */
const rowTitleLength = 32;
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
  "acp-chat-scrollbar max-h-68 overflow-auto whitespace-pre-wrap break-words rounded-md border border-foreground/10 bg-foreground/[0.04] p-3 font-mono text-xs leading-relaxed dark:bg-foreground/[0.08]";
const sectionLabelClass =
  "mb-1 font-medium text-[10px] text-muted-foreground uppercase tracking-wide";
const partTestIds = { input: "acp-tool-input", output: "acp-tool-output" };

/** Read only a bounded scalar preview; never stringify a closed tool's payload. */
function toolSummary(block: AcpToolCallBlock): string {
  const input = block.rawInput;
  if (typeof input === "string") return preview(input);
  const command = readCommand(input);
  if (command) return preview(command);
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

const statusByAcp: Record<AcpToolCallBlock["status"], ChatToolStatus> = {
  pending: "pending",
  in_progress: "running",
  completed: "done",
  failed: "failed",
};

/** Bodies by ACP's own tool kinds, for agents that report a kind but no familiar name. */
const bodyByKind: Partial<Record<NonNullable<AcpToolCallBlock["toolKind"]>, string>> = {
  execute: "shell",
  read: "read",
  search: "grep",
  fetch: "web_fetch",
};

/** A result that is one fenced block is the fence's content; the fence is markup, not output. */
function unfence(text: string): string {
  return /^\s*```[^\n`]*\n([\s\S]*?)\n?```\s*$/.exec(text)?.[1] ?? text;
}

/** The call's plain-text result, or undefined when it holds anything richer. */
function plainOutput(block: AcpToolCallBlock): { text: string | undefined } | undefined {
  if (!block.content?.length) return { text: outputText(block.rawOutput) };
  const texts: string[] = [];
  for (const item of block.content) {
    if (item.type !== "content" || item.content.type !== "text") return undefined;
    texts.push(unfence(item.content.text));
  }
  return { text: texts.join("\n") };
}

/** The body both products share for this kind of tool, when the call fits it. */
function sharedBody(block: AcpToolCallBlock): ReactNode | undefined {
  const kind = block.toolKind ? bodyByKind[block.toolKind] : undefined;
  const body = (block.name && chatToolBody(block.name)) || (kind && chatToolBody(kind));
  const output = body && plainOutput(block);
  if (!output) return undefined;
  // A structured result without readable text belongs in the generic view.
  if (output.text === undefined && block.rawOutput != null) return undefined;
  return body({
    status: block.outcome ?? statusByAcp[block.status],
    input: block.rawInput,
    output: output.text,
    ...(block.status === "failed" && output.text ? { errorText: output.text } : {}),
    testIds: partTestIds,
  });
}

/** Whether opening the row shows anything the row itself does not already say. */
function hasDetails(block: AcpToolCallBlock): boolean {
  return (
    block.rawInput !== undefined ||
    block.rawOutput !== undefined ||
    Boolean(block.content?.length) ||
    Boolean(block.locations?.length) ||
    // A long title is cut short in the row, so the full text needs somewhere to go.
    (block.title?.length ?? 0) > rowTitleLength
  );
}

/** A compact, closed row; opening it mounts the call's details on demand. */
export function AcpToolCallView({
  block,
  statusLabels,
  outcomeLabels,
  resolveResource,
  resourceLabels,
  detailLabels,
}: AcpToolCallViewProps) {
  const state = kuiToolState(block.status);
  const statusLabel =
    block.outcome === "cancelled"
      ? (outcomeLabels?.cancelled ?? "Stopped")
      : block.outcome === "interrupted"
        ? (outcomeLabels?.interrupted ?? "Interrupted")
        : (statusLabels?.[state] ?? defaultStatusLabels[state]);
  const kind = block.toolKind ?? "other";
  return (
    <ChatToolRow
      testIdPrefix="acp-tool"
      data={{ "data-tool-call-id": block.id, "data-parent-tool-call-id": parentToolCallId(block) }}
      name={block.name ? preview(block.name) : (detailLabels?.kinds?.[kind] ?? kindLabels[kind])}
      detail={toolSummary(block)}
      status={block.outcome ?? statusByAcp[block.status]}
      statusLabel={statusLabel}
    >
      {hasDetails(block)
        ? () => (
            <ToolDetails
              block={block}
              resolveResource={resolveResource}
              resourceLabels={resourceLabels}
              detailLabels={detailLabels}
            />
          )
        : undefined}
    </ChatToolRow>
  );
}

function ToolDetails({
  block,
  resolveResource,
  resourceLabels,
  detailLabels,
}: AcpToolCallViewProps) {
  const labels = { ...defaultDetailLabels, ...detailLabels };
  const chatLabels = useMemo(() => {
    const { command, output, error, raw, path, pattern } = detailLabels ?? {};
    return Object.fromEntries(
      Object.entries({ command, output, error, raw, path, pattern }).filter(([, text]) => text),
    );
  }, [detailLabels]);
  const hasContent = Boolean(block.content?.length);
  const hasInput = block.rawInput !== undefined;
  const hasOutput = block.rawOutput !== undefined;
  const hasLocations = Boolean(block.locations?.length);
  const formatted =
    hasContent || hasInput || hasOutput || hasLocations ? (
      <>
        {hasLocations && (
          <ul
            className="space-y-1 pr-16 font-mono text-muted-foreground text-xs"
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
        {sharedBody(block) ?? (
          <GenericBody
            block={block}
            labels={labels}
            resolveResource={resolveResource}
            resourceLabels={resourceLabels}
          />
        )}
      </>
    ) : undefined;
  return (
    <ChatUiProvider labels={chatLabels}>
      <ChatToolDetails
        testId="acp-tool-raw"
        formatted={formatted}
        raw={() => (
          <>
            {block.title && (
              <ChatToolInputCard className="pr-16" label={labels.title} input={block.title} />
            )}
            {hasInput && (
              <div data-testid="acp-tool-raw-input">
                <ChatToolInputCard label={labels.input} input={block.rawInput} />
              </div>
            )}
            {hasOutput && (
              <div data-testid="acp-tool-raw-output">
                <ChatToolInputCard label={labels.output} input={block.rawOutput} />
              </div>
            )}
            {hasContent && (
              <div data-testid="acp-tool-raw-content">
                <ChatToolInputCard label={labels.content} input={block.content} />
              </div>
            )}
          </>
        )}
      />
    </ChatUiProvider>
  );
}

/** Tools without a dedicated body: search hits, diffs, resources, or plain text. */
function GenericBody({
  block,
  labels,
  resolveResource,
  resourceLabels,
}: Pick<AcpToolCallViewProps, "block" | "resolveResource" | "resourceLabels"> & {
  labels: AcpToolDetailLabels;
}) {
  const hasContent = Boolean(block.content?.length);
  const hasOutput = block.rawOutput !== undefined;
  const isError = block.status === "failed";
  const input = inputDetail(block.rawInput, block.toolKind === "execute", labels);
  const output = outputText(block.rawOutput);
  const search = extractAcpSearchPresentation(block);
  return (
    <>
      {input && <TextDetail label={input.label} testId="acp-tool-input" value={input.value} />}
      {search.results.length > 0 ? (
        <section data-testid="acp-search-results" className="min-w-0 space-y-2">
          <h4 className={sectionLabelClass}>{labels.searchResults}</h4>
          {search.query ? (
            <p className="break-words text-muted-foreground text-xs">{search.query}</p>
          ) : null}
          <ul className="min-w-0 space-y-3">
            {search.results.map((result, index) => (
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
          <section data-testid="acp-tool-output" className="min-w-0">
            <h4 className={sectionLabelClass}>{isError ? labels.error : labels.output}</h4>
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
              <p className="text-muted-foreground text-xs">{labels.structuredResult}</p>
            )}
          </section>
        )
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
    <section data-testid={testId} className="min-w-0">
      <h4 className={sectionLabelClass}>{label}</h4>
      <pre className={surfaceClass}>{value === "" ? '""' : value}</pre>
    </section>
  );
}
