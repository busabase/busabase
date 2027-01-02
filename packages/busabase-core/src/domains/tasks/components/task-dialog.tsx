"use client";

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { Dialog, DialogClose } from "kui/dialog";
import { TooltipProvider } from "kui/tooltip";
import { Maximize2, X } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { type ReactNode, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useCoreI18n } from "../../../i18n";
import { DialogContent } from "../../dashboard/components/localized-dialog-content";
import { ConfirmActionDialog } from "../../dashboard/components/primitives";
import {
  restoreToolbarFocus,
  RecordToolbarButton as ToolbarButton,
} from "../../dashboard/components/record-toolbar-button";
import { mergeSearchIntoHref } from "../../dashboard/helpers/link-search";
import { useTaskCopy } from "../hooks/use-task-copy";
import { TaskById } from "./task-by-id";

interface FrameProps {
  /** With a `DialogTitle` in it. */
  children: ReactNode;
  className: string;
  /** Its own page, for what has one. */
  href?: string;
  id: string;
  isOpen: boolean;
  /** What kind of thing it is, above it. */
  kind: string;
  onClose: () => void;
}

/** What stands over the calendar or Home, as an open record does over its table. */
export function DialogFrame({ children, className, href, id, isOpen, kind, onClose }: FrameProps) {
  const messages = useCoreI18n();
  const { copy } = useTaskCopy();
  const search = useSearch();
  const [, navigate] = useLocation();
  const box = useRef<HTMLDivElement>(null);
  const openedFrom = useRef<Element | null>(null);
  /** Where they were about to go with words that nobody was sent yet. */
  const [leaving, setLeaving] = useState<(() => void) | null>(null);

  const hasUnsent = () => Boolean(box.current?.querySelector("[data-unsaved-comment]"));
  const close = () => (hasUnsent() ? setLeaving(() => onClose) : onClose());

  return (
    <Dialog onOpenChange={(open) => (open ? undefined : close())} open={isOpen}>
      <DialogContent
        aria-describedby={undefined}
        className={`flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden rounded-lg bg-card p-0 outline-none ${className}`}
        data-task-dialog={id}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // The list of one day is back in its place and has the keyboard.
          if (document.querySelector('[role="dialog"][data-state="open"]')) return;
          const from = openedFrom.current;
          const isThere = from instanceof HTMLElement && from.isConnected && from !== document.body;
          const bar = document.querySelector<HTMLElement>(
            `[data-calendar-task=${JSON.stringify(id)}] [aria-haspopup="dialog"]`,
          );
          // Finished, it is not there any more: then the keyboard goes on from the page itself.
          const page = document.querySelector<HTMLElement>("[data-dashboard-scroll][tabindex]");
          restoreToolbarFocus(event, isThere ? from : (bar ?? page));
        }}
        onEscapeKeyDown={(event) => {
          // It ends what is being typed, or a word that is still being put together.
          if (
            event.isComposing ||
            (event.target instanceof Element && event.target.closest("[data-field-escape]"))
          ) {
            event.preventDefault();
          }
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          openedFrom.current = document.activeElement;
          box.current?.focus({ preventScroll: true });
        }}
        ref={box}
        showCloseButton={false}
      >
        <TooltipProvider delayDuration={250}>
          <header className="flex h-12 shrink-0 items-center gap-1 border-border/60 border-b pr-2 pl-5">
            <p className="min-w-0 flex-1 truncate text-muted-foreground text-sm">{kind}</p>
            {href ? (
              <ToolbarButton asChild label={messages.recordView.openFullPage}>
                <Link
                  // It would go on forever when they stay to finish their words.
                  data-nprogress="ignore"
                  href={href}
                  onClick={(event) => {
                    if (!hasUnsent()) return;
                    event.preventDefault();
                    setLeaving(() => () => navigate(mergeSearchIntoHref(href, search)));
                  }}
                >
                  <Maximize2 aria-hidden />
                </Link>
              </ToolbarButton>
            ) : null}
            <DialogClose asChild>
              <ToolbarButton label={messages.common.close}>
                <X aria-hidden />
              </ToolbarButton>
            </DialogClose>
          </header>
        </TooltipProvider>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {/* Inside what scrolls, or something that stays in sight would stand lower by it. */}
          <div className="p-5">{children}</div>
        </div>
        <ConfirmActionDialog
          body={copy.unsentBody}
          cancelLabel={copy.unsentKeep}
          confirmLabel={copy.unsentClose}
          onCancel={() => setLeaving(null)}
          onConfirm={() => {
            setLeaving(null);
            leaving?.();
          }}
          open={leaving !== null}
          title={copy.unsentTitle}
        />
      </DialogContent>
    </Dialog>
  );
}

/** Everything that the page of a task has, without leaving for it. */
export function TaskDialog({
  id,
  isOpen,
  onClose,
  orpc,
  title,
}: {
  id: string;
  isOpen: boolean;
  onClose: () => void;
  orpc: BusabaseQueryUtils;
  /** To be read while the rest is still on its way. */
  title?: string;
}) {
  const { copy } = useTaskCopy();
  return (
    <DialogFrame
      className="min-h-[min(32rem,calc(100dvh-2rem))] max-w-5xl"
      href={`/tasks/${id}`}
      id={id}
      isOpen={isOpen}
      kind={copy.title}
      onClose={onClose}
    >
      <TaskById isInDialog key={id} orpc={orpc} taskId={id} title={title} />
    </DialogFrame>
  );
}
