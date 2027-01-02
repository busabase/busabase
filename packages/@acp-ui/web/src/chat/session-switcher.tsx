"use client";

import { Button } from "kui/button";
import { Popover, PopoverContent, PopoverTrigger } from "kui/popover";
import { cn } from "kui/utils";
import { ChevronDownIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useState } from "react";
import {
  ChatSessionAttentionDot,
  ChatSessionLeadIcon,
  ChatSessionList,
  type ChatSessionListProps,
  type ChatSessionStatus,
  DEFAULT_CHAT_SESSION_LABELS,
  otherSessionsStatus,
} from "./session-list";

/** The header button that names the current session and opens the others. */
export function ChatSessionTrigger({
  title,
  eyebrow,
  status,
  statusLabel,
  attention,
  attentionLabel,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, "title" | "children"> & {
  title: string;
  /** Small line above the title, e.g. a project name. */
  eyebrow?: string | null;
  status?: ChatSessionStatus;
  statusLabel?: string;
  attention?: "waiting" | "failed" | "running" | null;
  attentionLabel?: string;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={cn("h-8 min-w-0 max-w-xs gap-1.5 px-2 font-normal", className)}
      {...props}
    >
      <ChatSessionLeadIcon status={status} label={statusLabel} />
      <span className="flex min-w-0 flex-col items-start leading-tight">
        {eyebrow ? (
          <span className="max-w-full truncate text-[10px] text-muted-foreground">{eyebrow}</span>
        ) : null}
        <span className="max-w-full truncate" title={title}>
          {title}
        </span>
      </span>
      <ChatSessionAttentionDot status={attention ?? null} label={attentionLabel} />
      <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0" />
    </Button>
  );
}

export interface ChatSessionSwitcherProps extends Omit<ChatSessionListProps, "autoFocusSearch"> {
  /** Current session's title, or the "new session" wording before the first message. */
  title: string;
  /** Small line above the title, for a host that does not name the agent elsewhere. */
  eyebrow?: string;
  status?: ChatSessionStatus;
  triggerLabel?: string;
  triggerTestId?: string;
  triggerClassName?: string;
  /** For a host that prepares something when the list opens. */
  onOpenChange?: (open: boolean) => void;
  /** Pinned above the list, e.g. "New session". Call `close` after acting. */
  header?: (close: () => void) => ReactNode;
  /** Pinned below the list, e.g. "Keep on the left". */
  footer?: (close: () => void) => ReactNode;
}

/** A focused search field would raise the phone's keyboard over the list just opened. */
const isTouch = () => window.matchMedia?.("(hover: none)").matches ?? false;

/** Click the session's title, get every other session: search, rename, switch. */
export function ChatSessionSwitcher({
  title,
  eyebrow,
  status,
  triggerLabel,
  triggerTestId,
  triggerClassName,
  onOpenChange,
  header,
  footer,
  onSelect,
  labels,
  ...list
}: ChatSessionSwitcherProps) {
  const [open, setOpen] = useState(false);
  const change = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  const close = () => change(false);
  const text = { ...DEFAULT_CHAT_SESSION_LABELS, ...labels };
  const attention = otherSessionsStatus(list.sessions, list.activeId);
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <ChatSessionTrigger
          title={title}
          eyebrow={eyebrow}
          status={status}
          statusLabel={
            status === "waiting" || status === "running" || status === "failed"
              ? text[status]
              : undefined
          }
          attention={attention}
          attentionLabel={attention ? text[attention] : undefined}
          aria-label={triggerLabel ? `${triggerLabel}: ${title}` : undefined}
          data-testid={triggerTestId}
          className={triggerClassName}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        onOpenAutoFocus={(event) => {
          if (isTouch()) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          // The chosen session put the caret in its field; don't fetch it back.
          if (document.activeElement?.matches("textarea, [contenteditable=true]"))
            event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if ((event.target as HTMLElement | null)?.closest("[data-session-rename]"))
            event.preventDefault();
        }}
        className="flex max-h-[min(70vh,var(--radix-popover-content-available-height))] w-[min(22rem,calc(100vw-1rem))] flex-col overflow-hidden p-0"
      >
        {header ? <div className="shrink-0 border-b p-1">{header(close)}</div> : null}
        <ChatSessionList
          {...list}
          labels={labels}
          autoFocusSearch={open && !isTouch()}
          onSelect={(id) => {
            close();
            onSelect(id);
          }}
          className="flex-1"
        />
        {footer ? <div className="shrink-0 border-t p-1">{footer(close)}</div> : null}
      </PopoverContent>
    </Popover>
  );
}
