"use client";

import { PromptInputFooter, PromptInputSubmit } from "kui/ai-elements/prompt-input";
import { Button } from "kui/button";
import { cn } from "kui/utils";
import type { ReactNode } from "react";
import { useChatUi } from "./labels";

/**
 * The input box itself: give this class to kui's `PromptInput`.
 *
 * `chat.css` holds the default surface and shadow. A product with its own sets
 * `--chat-composer-bg`, `--chat-composer-shadow` and
 * `--chat-composer-shadow-active` on the same element.
 */
export const chatComposerFrameClass =
  "acp-chat-composer relative z-10 w-full rounded-2xl border-0 bg-[var(--chat-composer-bg)] ring-1 ring-black/[0.03] shadow-[var(--chat-composer-shadow)] transition-shadow duration-300 hover:shadow-[var(--chat-composer-shadow-active)] focus-within:ring-black/[0.05] focus-within:shadow-[var(--chat-composer-shadow-active)] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.04),0_1px_3px_rgba(0,0,0,0.2)] dark:focus-within:shadow-[0_0_0_3px_rgba(255,255,255,0.06),0_1px_3px_rgba(0,0,0,0.2)] [&>div]:rounded-2xl [&_[data-slot=input-group]]:border-transparent [&_[data-slot=input-group]]:bg-transparent [&_[data-slot=input-group]]:shadow-none [&_[data-slot=input-group]]:ring-0";

/** The text field inside the frame. */
export const chatComposerTextClass =
  "bg-transparent p-3 pb-1 text-[15px] leading-relaxed text-foreground placeholder:text-muted-foreground/80";

/**
 * Whether a chat that just opened may put the caret in its field.
 *
 * Opening a session is usually followed by typing. On phones and tablets it
 * would throw the keyboard up over what the user came to read; the touch-point
 * check also catches large tablets that report a mouse.
 *
 * A session can also finish loading after the user has gone on: taking the caret
 * then closes the menu they just opened, or redirects what they type.
 */
export const shouldAutoFocusComposer = (field?: Element | null): boolean =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(hover: hover) and (pointer: fine)").matches === true &&
  navigator.maxTouchPoints === 0 &&
  !isUserElsewhere(field);

const OPEN_LAYER = ["dialog", "alertdialog", "menu", "listbox"]
  .map((role) => `[role="${role}"][data-state="open"]`)
  .join();

const isUserElsewhere = (field?: Element | null): boolean => {
  const active = document.activeElement;
  if (!active || active === field) return false;
  if (active.matches("input, textarea, select, [contenteditable='true']")) return true;
  const layer = active.closest(OPEN_LAYER);
  return layer !== null && !(field && layer.contains(field));
};

/** A quiet square button in the bar under the text: add, voice, settings. */
export const chatComposerToolClass =
  "h-8 w-8 rounded-md border-0 bg-transparent text-muted-foreground/80 transition-colors hover:bg-foreground/[0.05] hover:text-foreground [&_svg]:size-4";

/** The bar under the text: what goes in on the left, model and send on the right. */
export function ChatComposerFooter({
  leading,
  trailing,
  className,
}: {
  leading: ReactNode;
  trailing: ReactNode;
  className?: string;
}) {
  return (
    <PromptInputFooter className="mt-1 flex-nowrap overflow-hidden bg-transparent px-3 !py-0 !pb-3">
      <div
        className={cn(
          "@container/composer flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1",
          className,
        )}
      >
        <div className="flex min-w-0 shrink-0 items-center gap-1" data-composer-leading>
          {leading}
        </div>
        <div
          className="ml-auto flex w-full min-w-0 flex-1 basis-full items-center justify-end gap-1 @[20rem]/composer:w-auto @[20rem]/composer:basis-0 [&>button]:min-w-8 [&>button]:shrink-0"
          data-composer-trailing
        >
          {trailing}
        </div>
      </div>
    </PromptInputFooter>
  );
}

function SendArrowIcon() {
  return (
    <svg
      aria-hidden="true"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2"
      viewBox="0 0 24 24"
    >
      <path d="M12 21V4" />
      <path d="m5 11 7-7 7 7" />
    </svg>
  );
}

const roundButtonClass =
  "size-8 rounded-full shadow-sm transition-transform duration-200 hover:scale-105 active:scale-95 [&_svg]:size-4";

/**
 * Send, or stop while the agent works. A product that queues messages sent
 * mid-answer sets `canQueue`, and both buttons show.
 */
export function ChatSendControls({
  busy = false,
  disabled = false,
  canQueue = false,
  onStop,
  sendLabel,
  stopLabel,
}: {
  /** The agent is answering. */
  busy?: boolean;
  /** Nothing to send, or sending is not possible now. Never disables stop. */
  disabled?: boolean;
  canQueue?: boolean;
  /** Without it a busy agent cannot be interrupted, and only send is shown. */
  onStop?: () => void;
  sendLabel?: string;
  stopLabel?: string;
}) {
  const { labels } = useChatUi();
  const send = (
    <PromptInputSubmit
      aria-label={sendLabel ?? labels.send}
      className={cn(roundButtonClass, "bg-primary")}
      disabled={disabled}
      // Sending is followed by typing, so the caret stays in the text.
      onMouseDown={(event) => event.preventDefault()}
    >
      <SendArrowIcon />
    </PromptInputSubmit>
  );
  if (!busy || !onStop) return send;
  return (
    <div className="flex items-center gap-1.5">
      <Button
        type="button"
        size="icon"
        variant="ghost"
        aria-label={stopLabel ?? labels.stop}
        className={cn(
          roundButtonClass,
          "bg-destructive text-destructive-foreground ring-1 ring-destructive/15 hover:bg-destructive hover:text-destructive-foreground",
        )}
        // So is stopping.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onStop}
      >
        <svg aria-hidden="true" className="size-4" fill="currentColor" viewBox="0 0 24 24">
          <rect height="16" rx="3" width="16" x="4" y="4" />
        </svg>
      </Button>
      {canQueue ? send : null}
    </div>
  );
}
