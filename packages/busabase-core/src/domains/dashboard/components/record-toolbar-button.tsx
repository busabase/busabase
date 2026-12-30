"use client";

import { Button } from "kui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "kui/tooltip";
import { cn } from "kui/utils";
import type { ComponentProps, ReactElement } from "react";
import { createPortal } from "react-dom";

interface Props extends ComponentProps<typeof Button> {
  label: string;
}

/** Returning from a modal should leave Escape available to close the record. */
export function restoreToolbarFocus(event: Event, trigger?: HTMLElement | null) {
  if (!trigger?.isConnected) return;
  event.preventDefault();
  trigger.dataset.restoringFocus = "true";
  trigger.focus({ preventScroll: true });
  delete trigger.dataset.restoringFocus;
}

/** Removing an inline tooltip during Tab makes the dialog's focus trap reset focus. */
export function RecordToolbarTooltip({
  label,
  children,
}: {
  label: string;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        asChild
        onFocus={(event) => {
          if (event.currentTarget.dataset.restoringFocus) event.preventDefault();
        }}
      >
        {children}
      </TooltipTrigger>
      {typeof document !== "undefined" &&
        createPortal(
          <TooltipContent side="bottom" className="max-w-xs break-words">
            {label}
          </TooltipContent>,
          document.body,
        )}
    </Tooltip>
  );
}

/** Also accepts Radix trigger props and refs, or a link as the focusable child. */
export function RecordToolbarButton({ label, className, ...props }: Props) {
  return (
    <RecordToolbarTooltip label={label}>
      <Button
        {...props}
        aria-label={label}
        className={cn(
          "shrink-0 text-muted-foreground hover:bg-muted hover:text-foreground aria-disabled:opacity-50 max-sm:size-11 sm:pointer-coarse:size-10",
          className,
        )}
        size="icon-sm"
        type={props.asChild ? undefined : "button"}
        variant="ghost"
      />
    </RecordToolbarTooltip>
  );
}
