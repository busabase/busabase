"use client";

import { cn } from "kui/utils";
import { Loader2 } from "lucide-react";
import type { ReactNode } from "react";

/**
 * Text that shimmers slowly while the agent is working on it. The animation
 * comes from `chat.css`; without that stylesheet the text simply stays still.
 */
export function WorkPulseText({
  children,
  className,
  active = true,
}: {
  children: ReactNode;
  className?: string;
  active?: boolean;
}) {
  return (
    <span className={cn(active ? "acp-work-pulse-text" : undefined, className)}>{children}</span>
  );
}

/** One quiet "still working" line: presence dot, label, optional detail. */
export function WorkPulseStatus({
  label,
  detail,
  className,
}: {
  label: string;
  detail?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "acp-work-pulse-enter inline-flex max-w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-xs text-muted-foreground/75",
        className,
      )}
      role="status"
      aria-label={label}
    >
      <WorkPulsePresence />
      <span className="min-w-0 truncate">
        <WorkPulseText className="font-normal">{label}</WorkPulseText>
        {detail ? <span className="ml-1.5 text-xs text-muted-foreground/70">{detail}</span> : null}
      </span>
    </div>
  );
}

export function WorkPulsePresence({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "acp-agent-presence flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary",
        className,
      )}
      aria-hidden="true"
    >
      <Loader2 className="size-3.5 animate-spin" />
    </span>
  );
}
