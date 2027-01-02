"use client";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "kui/collapsible";
import { cn } from "kui/utils";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleIcon,
  Loader2Icon,
  SquareIcon,
  XCircleIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import type { ChatToolStatus } from "./tool-fields";
import { WorkPulseText } from "./work-pulse";

const STATUS_ICONS = {
  pending: CircleIcon,
  running: Loader2Icon,
  done: CheckIcon,
  failed: XCircleIcon,
  cancelled: SquareIcon,
  interrupted: CircleAlertIcon,
} satisfies Record<ChatToolStatus, typeof CheckIcon>;

export interface ChatToolRowProps {
  /** What ran, e.g. "Bash". */
  name: string;
  /** What it ran on: the command, path, query or URL. */
  detail?: string | null;
  status: ChatToolStatus;
  /** Announced to assistive tech and shown on hover; the icon alone is not text. */
  statusLabel?: string;
  /** Host badge between the detail and the chevron, e.g. a background-job state. */
  badge?: ReactNode;
  /**
   * The expanded body. A function is only called while the row is open, so a
   * closed row never touches a multi-megabyte payload. Omit for a plain row.
   */
  children?: ReactNode | (() => ReactNode);
  /** Keep the body mounted while closed (state inside it survives a collapse). */
  keepMounted?: boolean;
  className?: string;
  /** Prefix for the row's test ids: `<prefix>-call`, `-status`, `-details`, … */
  testIdPrefix?: string;
  /** Extra `data-*` attributes for the outer element. */
  data?: Record<`data-${string}`, string | undefined>;
}

/** Its own component, so a host renderer may use hooks without tying them to the row's. */
function ToolRowBody({ render }: { render: () => ReactNode }) {
  return render();
}

/** One tool call: a single quiet line that opens into its details. */
export function ChatToolRow({
  name,
  detail,
  status,
  statusLabel,
  badge,
  children,
  keepMounted = false,
  className,
  testIdPrefix,
  data,
}: ChatToolRowProps) {
  const [open, setOpen] = useState(false);
  const id = (part: string) => (testIdPrefix ? `${testIdPrefix}-${part}` : undefined);
  const running = status === "running";
  const StatusIcon = STATUS_ICONS[status];
  const line = (
    <>
      <span
        data-testid={id("status")}
        {...(statusLabel
          ? { role: "status", "aria-label": statusLabel, title: statusLabel }
          : undefined)}
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-full",
          running && "bg-primary/15 text-primary",
          status === "failed" ? "text-destructive" : !running && "text-muted-foreground",
        )}
      >
        <StatusIcon
          aria-hidden="true"
          className={cn("size-3", running && "animate-spin motion-reduce:animate-none")}
        />
        {statusLabel ? <span className="sr-only">{statusLabel}</span> : null}
      </span>
      <span data-testid={id("kind")} className="flex min-w-0 max-w-[50%] shrink-0">
        <WorkPulseText
          active={running}
          className="truncate font-medium text-[13px] text-muted-foreground"
        >
          {name}
          {detail ? ":" : ""}
        </WorkPulseText>
      </span>
      {detail ? (
        <span data-testid={id("summary")} className="flex min-w-0">
          <WorkPulseText
            active={running}
            className="min-w-0 truncate font-mono text-[11px] text-muted-foreground/70"
          >
            {detail}
          </WorkPulseText>
        </span>
      ) : null}
      {badge}
    </>
  );
  const lineClass = cn(
    "inline-flex max-w-full items-center gap-1.5 self-start rounded-md px-1.5 py-1 text-left transition-colors",
    running && "acp-tool-running",
  );

  if (children === undefined || children === null)
    return (
      <div
        className={cn("not-prose inline-flex w-full min-w-0 flex-col", className)}
        data-testid={id("call")}
        data-tool-readonly="true"
        {...data}
      >
        <div className={lineClass}>{line}</div>
      </div>
    );

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className={cn("group/tool-row not-prose flex w-full min-w-0 flex-col", className)}
      data-testid={id("call")}
      {...data}
    >
      <CollapsibleTrigger
        data-testid={id("call-trigger")}
        className={cn(
          lineClass,
          "cursor-pointer outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 active:scale-[0.98]",
        )}
      >
        {line}
        <ChevronDownIcon
          aria-hidden="true"
          className="size-3 shrink-0 text-muted-foreground/60 transition-transform group-data-[state=open]/tool-row:rotate-180 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      {open || keepMounted ? (
        <CollapsibleContent
          forceMount={keepMounted ? true : undefined}
          data-testid={id("details")}
          className="relative mt-2 w-full min-w-0 max-w-2xl space-y-3 rounded-md border-border/70 border-l bg-muted/20 py-2 pr-1 pl-3 text-xs [overflow-wrap:anywhere] data-[state=closed]:hidden data-[state=open]:animate-in data-[state=open]:fade-in-0 motion-reduce:animate-none"
        >
          {typeof children === "function" ? <ToolRowBody render={children} /> : children}
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  );
}

/** Counts per category; the wording belongs to the product. */
export interface ChatToolRunCounts {
  explore: number;
  search: number;
  edit: number;
  run: number;
  other: number;
  total: number;
}

export interface ChatToolRunLabels {
  explored: (count: number) => string;
  searched: (count: number) => string;
  edited: (count: number) => string;
  ran: (count: number) => string;
  usedTools: (count: number) => string;
}

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

export const DEFAULT_CHAT_TOOL_RUN_LABELS: ChatToolRunLabels = {
  explored: (n) => `Explored ${n} ${plural(n, "file", "files")}`,
  searched: (n) => `Ran ${n} ${plural(n, "search", "searches")}`,
  edited: (n) => `Edited ${n} ${plural(n, "file", "files")}`,
  ran: (n) => `Ran ${n} ${plural(n, "command", "commands")}`,
  usedTools: (n) => `Used ${n} ${plural(n, "tool", "tools")}`,
};

/** "Explored 3 files, Ran 2 commands". */
export function formatToolRunTitle(
  { explore, search, edit, run, other, total }: ChatToolRunCounts,
  labels: ChatToolRunLabels,
): string {
  const parts: string[] = [];
  if (explore > 0) parts.push(labels.explored(explore));
  if (search > 0) parts.push(labels.searched(search));
  if (edit > 0) parts.push(labels.edited(edit));
  if (run > 0) parts.push(labels.ran(run));
  if (other > 0) parts.push(labels.usedTools(other));
  return parts.length > 0 ? parts.join(", ") : labels.usedTools(total);
}

/** Two or more consecutive tool calls folded into one row. Open while any is running. */
export function ChatToolRunRow({
  title,
  running,
  children,
  testId,
}: {
  title: string;
  running: boolean;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <Collapsible defaultOpen={running} className="group/tool-run inline-flex max-w-full flex-col">
      <CollapsibleTrigger
        data-testid={testId}
        className="inline-flex max-w-full cursor-pointer items-center gap-1.5 self-start rounded-md px-1.5 py-1 text-[13px] text-muted-foreground outline-none transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98]"
      >
        <span
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-full bg-muted/60",
            running && "acp-work-pulse-dot",
          )}
        >
          {running ? (
            <Loader2Icon className="size-3 animate-spin text-primary motion-reduce:animate-none" />
          ) : (
            <CheckIcon className="size-3 text-muted-foreground/70" />
          )}
        </span>
        <WorkPulseText active={running} className="min-w-0 truncate font-medium">
          {title}
        </WorkPulseText>
        <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground/60 transition-transform group-data-[state=open]/tool-run:rotate-180 motion-reduce:transition-none" />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1 space-y-1 py-1 pr-1 pl-1">{children}</CollapsibleContent>
    </Collapsible>
  );
}
