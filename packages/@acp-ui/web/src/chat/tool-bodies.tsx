"use client";

import { CodeBlock } from "kui/ai-elements/code-block";
import {
  ExternalLinkIcon,
  FileIcon,
  FilePlus2Icon,
  FileTextIcon,
  FolderIcon,
  GlobeIcon,
  SearchIcon,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { useChatUi } from "./labels";
import { ChatToolOutputCard } from "./tool-cards";
import {
  type ChatToolStatus,
  isRecord,
  languageFromPath,
  normalizeToolName,
  readCommand,
  readFilePath,
  readLines,
  readNumber,
  readOutputText,
  readString,
  readStrings,
} from "./tool-fields";

/** What a tool body needs to know about a call, independent of chat protocol. */
export interface ChatToolBodyProps {
  status: ChatToolStatus;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  /** Test ids for the part showing what was asked and the part showing what came back. */
  testIds?: { input?: string; output?: string };
}

/**
 * Renders the expanded body of one kind of tool. `undefined` means "this input
 * does not look like mine" — the caller falls back to the generic cards.
 */
export type ChatToolBody = (props: ChatToolBodyProps) => ReactNode | undefined;

const CODE_BLOCK_CLASS =
  "acp-chat-scrollbar max-h-[17rem] overflow-auto whitespace-pre-wrap break-words rounded-md border border-foreground/10 bg-foreground/[0.04] p-4 text-xs leading-6 dark:bg-foreground/[0.08]";
const LIST_CLASS =
  "acp-chat-scrollbar max-h-80 overflow-auto rounded-md border bg-card font-mono text-[11px]";
const SECTION_LABEL_CLASS =
  "mb-1 font-medium text-[10px] text-muted-foreground uppercase tracking-wide";
const MAX_FILE_PREVIEW_CHARS = 8_000;
const MAX_FETCH_PREVIEW_CHARS = 6_000;
const MAX_ROWS = 200;

type Language = ComponentProps<typeof CodeBlock>["language"];

function usePreview(text: string | undefined, max: number): string | undefined {
  const { labels } = useChatUi();
  if (text === undefined || text.length <= max) return text;
  return `${text.slice(0, max)}\n\n${labels.moreCharacters(text.length - max)}`;
}

function BusyNote({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-md border bg-card px-3 py-2 text-muted-foreground">{children}</div>
  );
}

function FailureNote({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div
      data-testid={testId}
      className="whitespace-pre-wrap break-words rounded-md border border-l-2 border-l-destructive bg-card p-3 font-mono text-foreground"
    >
      {children}
    </div>
  );
}

function TargetLine({
  icon,
  children,
  aside,
  testId,
}: {
  icon: ReactNode;
  children: ReactNode;
  aside?: ReactNode;
  testId?: string;
}) {
  return (
    // The right padding keeps long paths out from under the "Raw" toggle.
    <div
      data-testid={testId}
      className="flex items-center gap-2 rounded-md bg-card py-2 pr-16 pl-3 font-mono text-foreground"
    >
      <span className="shrink-0 text-muted-foreground [&_svg]:size-3.5">{icon}</span>
      <span className="min-w-0 truncate">{children}</span>
      {aside ? (
        <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">{aside}</span>
      ) : null}
    </div>
  );
}

function ShellBody({ status, input, output, errorText, testIds }: ChatToolBodyProps) {
  const { labels } = useChatUi();
  const command = readCommand(input);
  const description = readString(input, "description");
  const failed = status === "failed";
  const printed = readOutputText(output, "stdout", "output", "result", "content", "text");
  const text = failed
    ? (errorText ?? printed ?? labels.commandFailed)
    : status === "running"
      ? printed || undefined
      : printed;
  return (
    <div className="space-y-3">
      {description ? <p className="text-muted-foreground italic">{description}</p> : null}
      {command ? (
        <div data-testid={testIds?.input}>
          <h4 className={SECTION_LABEL_CLASS}>
            <span aria-hidden="true" className="mr-1.5 text-foreground/60">
              $
            </span>
            {labels.command}
          </h4>
          <pre className={CODE_BLOCK_CLASS}>{command}</pre>
        </div>
      ) : null}
      {text || status === "running" ? (
        <div data-testid={testIds?.output}>
          <h4 className={SECTION_LABEL_CLASS}>{failed ? labels.error : labels.output}</h4>
          {text ? (
            <pre
              className={`${CODE_BLOCK_CLASS}${failed ? " border-l-2 border-l-destructive text-destructive" : ""}`}
            >
              {text}
            </pre>
          ) : (
            <div className={`${CODE_BLOCK_CLASS} text-muted-foreground`}>{labels.running}</div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function FilePreview({
  code,
  path,
  testId,
}: {
  code: string;
  path: string | undefined;
  testId?: string;
}) {
  return (
    <div data-testid={testId}>
      <CodeBlock
        code={code}
        language={languageFromPath(path) as Language}
        className="acp-chat-scrollbar max-h-80 border-none [&_pre]:!bg-card"
      />
    </div>
  );
}

function ReadBody({ status, input, output, errorText, testIds }: ChatToolBodyProps) {
  const { labels } = useChatUi();
  const path = readFilePath(input);
  const offset = readNumber(input, "offset");
  const limit = readNumber(input, "limit");
  const text = readOutputText(output, "content", "text", "result");
  const preview = usePreview(status === "done" ? text : undefined, MAX_FILE_PREVIEW_CHARS);
  const range = [
    offset === undefined ? undefined : labels.offset(offset),
    limit === undefined ? undefined : labels.limit(limit),
  ].filter(Boolean);
  return (
    <div className="space-y-3">
      <TargetLine testId={testIds?.input} icon={<FileTextIcon />} aside={range.join(" · ")}>
        {path}
      </TargetLine>
      {status === "running" ? <BusyNote>{labels.reading}</BusyNote> : null}
      {status === "failed" ? (
        <FailureNote testId={testIds?.output}>{errorText ?? text ?? labels.readFailed}</FailureNote>
      ) : null}
      {preview ? <FilePreview testId={testIds?.output} code={preview} path={path} /> : null}
    </div>
  );
}

function WriteBody({ status, input, output, errorText, testIds }: ChatToolBodyProps) {
  const { labels } = useChatUi();
  const path = readFilePath(input);
  const content = isRecord(input) && typeof input.content === "string" ? input.content : undefined;
  const preview = usePreview(content, MAX_FILE_PREVIEW_CHARS);
  const bytes = status === "done" ? readNumber(output, "bytes") : undefined;
  return (
    <div className="space-y-3">
      <TargetLine
        testId={testIds?.input}
        icon={<FilePlus2Icon />}
        aside={bytes === undefined ? undefined : labels.bytes(bytes)}
      >
        {path}
      </TargetLine>
      {status === "running" ? <BusyNote>{labels.writing}</BusyNote> : null}
      {status === "failed" ? (
        <FailureNote testId={testIds?.output}>{errorText ?? labels.writeFailed}</FailureNote>
      ) : null}
      {preview !== undefined ? <FilePreview code={preview} path={path} /> : null}
    </div>
  );
}

function GrepBody({ status, input, output, errorText, testIds }: ChatToolBodyProps) {
  const { labels } = useChatUi();
  const matches = status === "done" ? readLines(output, "matches", "files") : [];
  const facts = [
    [labels.path, readString(input, "path")],
    [labels.glob, readString(input, "glob")],
    [labels.mode, readString(input, "output_mode")],
  ].filter(([, value]) => value);
  return (
    <div className="space-y-3">
      <div data-testid={testIds?.input} className="rounded-md bg-card py-2 pr-16 pl-3 font-mono">
        <div className="flex items-center gap-2 text-foreground">
          <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{readString(input, "pattern", "regex")}</span>
        </div>
        {facts.length > 0 ? (
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-5 text-[10px] text-muted-foreground">
            {facts.map(([label, value]) => (
              <span key={label}>
                {label}: {value}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {status === "running" ? <BusyNote>{labels.searching}</BusyNote> : null}
      {status === "failed" ? (
        <FailureNote testId={testIds?.output}>{errorText ?? labels.searchFailed}</FailureNote>
      ) : null}
      {status === "done" ? (
        <div data-testid={testIds?.output}>
          <div className={SECTION_LABEL_CLASS}>
            {matches.length === 0 ? labels.noMatches : labels.matches(matches.length)}
          </div>
          {matches.length > 0 ? (
            <div className={LIST_CLASS}>
              {matches.slice(0, MAX_ROWS).map((line, index) => (
                <div
                  key={`${index}-${line.slice(0, 40)}`}
                  className="whitespace-pre-wrap break-words border-border/30 border-b px-3 py-1 last:border-b-0"
                >
                  {line}
                </div>
              ))}
              <MoreRows total={matches.length} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function MoreRows({ total }: { total: number }) {
  const { labels } = useChatUi();
  if (total <= MAX_ROWS) return null;
  return (
    <div className="border-t bg-muted/30 px-3 py-1.5 text-muted-foreground italic">
      {labels.more(total - MAX_ROWS)}
    </div>
  );
}

function FileListBody({
  header,
  value,
  meta,
  status,
  output,
  errorText,
  testIds,
}: ChatToolBodyProps & { header: string; value: string; meta?: string }) {
  const { labels } = useChatUi();
  const entries = status === "done" ? readLines(output, "files", "entries") : [];
  return (
    <div className="space-y-3">
      <div data-testid={testIds?.input} className="rounded-md bg-card py-2 pr-16 pl-3 font-mono">
        <div className="flex items-center gap-2 text-foreground">
          <span className="shrink-0 text-[10px] text-muted-foreground uppercase tracking-wide">
            {header}
          </span>
          <span className="truncate">{value}</span>
        </div>
        {meta ? (
          <div className="mt-1 truncate text-[10px] text-muted-foreground">{meta}</div>
        ) : null}
      </div>
      {status === "running" ? <BusyNote>{labels.listing}</BusyNote> : null}
      {status === "failed" ? (
        <FailureNote testId={testIds?.output}>{errorText ?? labels.listingFailed}</FailureNote>
      ) : null}
      {status === "done" ? (
        <div data-testid={testIds?.output}>
          <div className={SECTION_LABEL_CLASS}>
            {entries.length === 0 ? labels.empty : labels.entries(entries.length)}
          </div>
          {entries.length > 0 ? (
            <div className={LIST_CLASS}>
              {entries.slice(0, MAX_ROWS).map((entry, index) => {
                const path = entry.trim();
                const Icon = path.endsWith("/") ? FolderIcon : FileIcon;
                return (
                  <div
                    key={`${index}-${path.slice(0, 40)}`}
                    className="flex items-center gap-2 border-border/30 border-b px-3 py-1 last:border-b-0"
                  >
                    <Icon className="size-3 shrink-0 text-muted-foreground" />
                    <span className="truncate text-foreground">{path}</span>
                  </div>
                );
              })}
              <MoreRows total={entries.length} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function FindBody(props: ChatToolBodyProps) {
  const { labels } = useChatUi();
  const path = readString(props.input, "path");
  return (
    <FileListBody
      {...props}
      header={labels.pattern}
      value={readString(props.input, "pattern") ?? ""}
      meta={path ? `${labels.path}: ${path}` : undefined}
    />
  );
}

function LsBody(props: ChatToolBodyProps) {
  const { labels } = useChatUi();
  const ignore = readStrings(props.input, "ignore")?.join(", ");
  return (
    <FileListBody
      {...props}
      header={labels.path}
      value={readString(props.input, "path") ?? ""}
      meta={ignore ? `${labels.ignore}: ${ignore}` : undefined}
    />
  );
}

function WebSearchBody({ status, input, output, errorText, testIds }: ChatToolBodyProps) {
  const { labels } = useChatUi();
  const bounded = "acp-chat-scrollbar max-h-[17rem] overflow-auto";
  return (
    <div className="space-y-3">
      <TargetLine testId={testIds?.input} icon={<SearchIcon />}>
        {readString(input, "query")}
      </TargetLine>
      {status === "running" ? <BusyNote>{labels.searching}</BusyNote> : null}
      {status === "failed" ? (
        <ChatToolOutputCard
          output={output}
          errorText={errorText ?? labels.searchFailed}
          className={bounded}
        />
      ) : null}
      {status === "done" ? <ChatToolOutputCard output={output} className={bounded} /> : null}
    </div>
  );
}

function WebFetchBody({ status, input, output, errorText, testIds }: ChatToolBodyProps) {
  const { labels } = useChatUi();
  const url = readString(input, "url", "uri") ?? "";
  const prompt = readString(input, "prompt");
  const text = usePreview(
    status === "done" ? readOutputText(output, "content", "text") : undefined,
    MAX_FETCH_PREVIEW_CHARS,
  );
  const title = status === "done" ? readString(output, "title") : undefined;
  // Tool input is model-written: only a web address may become a live link.
  const safe = /^https?:\/\//i.test(url);
  const address = (
    <>
      <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate font-mono">{url}</span>
    </>
  );
  return (
    <div className="space-y-3">
      <div data-testid={testIds?.input} className="space-y-1 rounded-md bg-card py-2 pr-16 pl-3">
        {safe ? (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex max-w-full items-center gap-1 text-foreground hover:underline"
          >
            {address}
            <ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground" />
          </a>
        ) : (
          <span className="inline-flex max-w-full items-center gap-1 text-foreground">
            {address}
          </span>
        )}
        {prompt ? (
          <div className="line-clamp-2 pl-5 text-[10px] text-muted-foreground italic">{prompt}</div>
        ) : null}
      </div>
      {status === "running" ? <BusyNote>{labels.fetching}</BusyNote> : null}
      {status === "failed" ? (
        <FailureNote testId={testIds?.output}>{errorText ?? labels.fetchFailed}</FailureNote>
      ) : null}
      {title ? <div className="font-medium text-foreground">{title}</div> : null}
      {text ? (
        <pre
          data-testid={testIds?.output}
          className="acp-chat-scrollbar max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-card p-3 text-[11px] leading-relaxed"
        >
          {text}
        </pre>
      ) : null}
    </div>
  );
}

const shell: ChatToolBody = (props) =>
  readCommand(props.input) || readString(props.input, "description") ? (
    <ShellBody {...props} />
  ) : undefined;
const read: ChatToolBody = (props) =>
  readFilePath(props.input) ? <ReadBody {...props} /> : undefined;
const write: ChatToolBody = (props) =>
  readFilePath(props.input) ? <WriteBody {...props} /> : undefined;
const find: ChatToolBody = (props) =>
  readString(props.input, "pattern") ? <FindBody {...props} /> : undefined;
const ls: ChatToolBody = (props) =>
  readString(props.input, "path") ? <LsBody {...props} /> : undefined;
const grep: ChatToolBody = (props) =>
  readString(props.input, "pattern", "regex") ? <GrepBody {...props} /> : undefined;
const webSearch: ChatToolBody = (props) =>
  readString(props.input, "query") ? <WebSearchBody {...props} /> : undefined;
const webFetch: ChatToolBody = (props) =>
  readString(props.input, "url", "uri") ? <WebFetchBody {...props} /> : undefined;

/** Tool bodies by normalized name. Products merge their own tools over these. */
export const CHAT_TOOL_BODIES: Readonly<Record<string, ChatToolBody>> = {
  bash: shell,
  execute: shell,
  shell,
  read,
  write,
  find,
  glob: find,
  ls,
  grep,
  search: grep,
  web_search: webSearch,
  websearch: webSearch,
  web_fetch: webFetch,
  webfetch: webFetch,
  fetch: webFetch,
};

/** The shared body for a tool name, if this layer knows the tool. */
export function chatToolBody(toolName: string): ChatToolBody | undefined {
  const key = normalizeToolName(toolName);
  return Object.hasOwn(CHAT_TOOL_BODIES, key) ? CHAT_TOOL_BODIES[key] : undefined;
}
