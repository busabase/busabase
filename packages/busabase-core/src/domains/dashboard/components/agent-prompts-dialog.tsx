"use client";

import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "kui/dialog";
import type { ComponentProps, ReactNode } from "react";
import { useCoreI18n } from "../../../i18n";
import { AgentPromptsView } from "./agent-prompts-view";
import { DialogContent } from "./localized-dialog-content";

type Props = Omit<ComponentProps<typeof AgentPromptsView>, "onHandedOff"> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  subject?: ReactNode;
  headerActions?: ReactNode;
  description?: ReactNode;
  onCloseAutoFocus?: ComponentProps<typeof DialogContent>["onCloseAutoFocus"];
};

/** Shared prompt presentation; each host supplies its own resource context. */
export function AgentPromptsDialog({
  open,
  onOpenChange,
  subject,
  headerActions,
  description,
  onCloseAutoFocus,
  ...viewProps
}: Props) {
  const messages = useCoreI18n();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="grid h-[80vh] max-h-[calc(100dvh-2rem)] w-[min(96vw,1020px)] min-w-0 grid-rows-[auto_auto_minmax(0,1fr)] gap-2 overflow-hidden p-4 sm:h-[min(640px,calc(100dvh-2rem))] sm:max-w-[1020px] sm:p-5"
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={(event) => {
          // Keep the direct-chat tooltip off the prompt introduction on open.
          if (headerActions && event.currentTarget instanceof HTMLElement) {
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
          }
        }}
      >
        <DialogHeader
          className={
            headerActions ? "flex-row items-center gap-2 space-y-0 pr-6" : "space-y-1 pr-6"
          }
        >
          <DialogTitle className={headerActions ? "min-w-0 flex-1 break-words" : "break-words"}>
            {messages.agentPrompts.title}
            {subject ? (
              <span className="ml-2 text-sm font-normal text-muted-foreground">{subject}</span>
            ) : null}
          </DialogTitle>
          {headerActions}
        </DialogHeader>
        <DialogDescription>{description ?? messages.agentPrompts.intro}</DialogDescription>
        <div className="min-h-0 overflow-y-auto sm:overflow-hidden">
          <AgentPromptsView {...viewProps} onHandedOff={() => onOpenChange(false)} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
