"use client";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "kui/collapsible";
import { cn } from "kui/utils";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleHelpIcon,
  Loader2Icon,
  type LucideIcon,
  PauseIcon,
  XCircleIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { WorkPulseText } from "./work-pulse";

/** `waiting` is the user's move: an open question or an approval. */
export type ChatProcessStatus = "running" | "waiting" | "done" | "stopped" | "failed";

const STATUS_ICONS: Record<ChatProcessStatus, LucideIcon> = {
  running: Loader2Icon,
  waiting: CircleHelpIcon,
  done: CheckCircle2Icon,
  stopped: PauseIcon,
  failed: XCircleIcon,
};

const headerClass =
  "inline-flex w-fit max-w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-sm text-muted-foreground";

/** "<1s", "42s", "3m 5s", "1h 2m" — or "—" when the clock makes no sense. */
export function formatChatDuration(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return "—";
  const seconds = Math.floor(milliseconds / 1_000);
  if (seconds < 1) return "<1s";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export interface ChatProcessProps {
  status: ChatProcessStatus;
  /** "Working for 5s", "Worked for 12s", "Waiting for your answer". */
  title: string;
  /** Tooltip and accessible name when they say more than the title. */
  description?: string;
  /** Stay open once the work is over; a live process is always shown open. */
  keepOpen?: boolean;
  /** The steps. Without any, the line is plain text: there is nothing to open. */
  children?: ReactNode;
  className?: string;
  /** Prefix for the test ids of the block, its summary line and its content. */
  testId?: string;
  /** Host data attributes for the outer element. */
  data?: Record<`data-${string}`, string | undefined>;
}

/**
 * Everything the agent did before its answer, under one line that says how long
 * it took. Open while the agent works or waits for the user, folded when done.
 */
export function ChatProcess({
  status,
  title,
  description = title,
  keepOpen = false,
  children,
  className,
  testId = "chat-process",
  data,
}: ChatProcessProps) {
  const live = status === "running" || status === "waiting";
  const [open, setOpen] = useState(live || keepOpen);
  useEffect(() => setOpen(live || keepOpen), [live, keepOpen]);

  const Icon = STATUS_ICONS[status];
  const header = (
    <>
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted/60">
        <Icon
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0",
            status === "done" ? "text-primary/80" : "text-primary",
            status === "running" && "animate-spin",
          )}
        />
      </span>
      <WorkPulseText
        active={status === "running"}
        className="min-w-0 truncate text-left font-medium"
      >
        {title}
      </WorkPulseText>
    </>
  );

  if (!children)
    return (
      <div {...data} className={cn("my-3 min-w-0", className)} data-testid={testId}>
        <div className={headerClass} data-testid={`${testId}-summary`} title={description}>
          {header}
        </div>
      </div>
    );

  return (
    <Collapsible
      {...data}
      open={open}
      onOpenChange={setOpen}
      className={cn("group my-3 min-w-0", className)}
      data-testid={testId}
    >
      <CollapsibleTrigger
        className={cn(
          headerClass,
          "cursor-pointer transition-colors hover:bg-muted/40 hover:text-foreground",
        )}
        data-testid={`${testId}-summary`}
        aria-label={description}
        title={description}
      >
        {header}
        <ChevronDownIcon
          aria-hidden="true"
          className="size-4 shrink-0 transition-transform group-data-[state=open]:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent
        className="mt-1 min-w-0 space-y-1 border-l border-border/70 bg-transparent py-1 pl-3 pr-1"
        data-testid={`${testId}-content`}
      >
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
