"use client";

import { Message, MessageContent } from "kui/ai-elements/message";
import { Button } from "kui/button";
import { cn } from "kui/utils";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, CopyIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useId, useState } from "react";
import { useChatUi } from "./labels";
import { formatChatDateTime, formatChatTime } from "./time";

export type ChatMessageRole = "user" | "assistant";

const LONG_MESSAGE_CHARS = 1_600;
const LONG_MESSAGE_LINES = 24;

/** Whether an older message is long enough to be shown folded. */
export function isLongChatMessage(text: string): boolean {
  if (text.length > LONG_MESSAGE_CHARS) return true;
  return text.split(/\r?\n/).length > LONG_MESSAGE_LINES;
}

/** Reveals on hover or keyboard focus; always visible where hovering is impossible. */
export const chatRevealClass =
  "opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100 [@media(hover:none)]:opacity-100";

/** One message's row: avatar, bubble or plain answer, and its footer. */
export function ChatMessageFrame({
  role,
  avatar,
  footer,
  children,
  className,
  contentClassName,
  ...props
}: Omit<ComponentProps<"div">, "role"> & {
  role: ChatMessageRole;
  avatar?: ReactNode;
  footer?: ReactNode;
  contentClassName?: string;
}) {
  const user = role === "user";
  return (
    <div
      {...props}
      className={cn(
        "group group/message flex w-full items-start gap-3",
        user ? "flex-row-reverse" : "flex-row",
        className,
      )}
    >
      {avatar}
      <Message from={role} className="min-w-0 flex-1 gap-1">
        <MessageContent
          data-slot="chat-message-content"
          className={cn(
            "[overflow-wrap:anywhere]",
            user
              ? "!max-w-[80%] !rounded-2xl !border-0 !bg-[var(--chat-bubble-user,var(--secondary))] !px-4 !py-3 !text-foreground !shadow-none ml-auto overflow-hidden"
              : "!border-0 !bg-transparent !p-0 !shadow-none w-full overflow-hidden",
            contentClassName,
          )}
        >
          {children}
        </MessageContent>
        {footer}
      </Message>
    </div>
  );
}

/** Folds a long message to a fixed height with a fade and a "show full" button. */
export function ChatMessageCollapse({
  role,
  collapsible,
  children,
}: {
  role: ChatMessageRole;
  collapsible: boolean;
  children: ReactNode;
}) {
  const { labels } = useChatUi();
  const contentId = useId();
  const [expanded, setExpanded] = useState(false);
  const folded = collapsible && !expanded;
  const align = role === "user" ? "justify-end" : "justify-start";
  return (
    <div className="relative">
      <div
        id={contentId}
        className={cn("min-w-0", folded && "max-h-96 overflow-hidden rounded-b-[var(--radius)]")}
      >
        {children}
      </div>
      {folded ? (
        <div
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-0 flex rounded-b-[var(--radius)] bg-gradient-to-t to-transparent px-2 pt-20 pb-2",
            role === "user"
              ? "from-[var(--chat-bubble-user,var(--secondary))] via-[var(--chat-bubble-user,var(--secondary))]"
              : "from-background via-background",
            align,
          )}
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={false}
            aria-controls={contentId}
            className="pointer-events-auto h-8 rounded-[var(--radius)] border border-border/60 bg-background/90 px-3 font-medium text-muted-foreground text-xs shadow-none hover:bg-background hover:text-foreground"
            onClick={() => setExpanded(true)}
          >
            {labels.showFullMessage}
            <ChevronDownIcon className="ml-1.5 size-3.5" />
          </Button>
        </div>
      ) : null}
      {collapsible && expanded ? (
        <div className={cn("mt-2 flex", align)}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={true}
            aria-controls={contentId}
            className="h-7 rounded-[var(--radius)] px-2.5 text-muted-foreground text-xs hover:bg-muted/70 hover:text-foreground"
            onClick={() => setExpanded(false)}
          >
            {labels.collapseMessage}
            <ChevronUpIcon className="ml-1.5 size-3.5" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** The quiet line under a message: who, when, and what can be done with it. */
export function ChatMessageFooter({
  role,
  alwaysVisible = false,
  className,
  children,
}: {
  role: ChatMessageRole;
  alwaysVisible?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "pointer-events-auto flex items-center gap-2",
        role === "user" ? "justify-end" : "justify-start",
        !alwaysVisible && chatRevealClass,
        className,
      )}
    >
      {children}
    </div>
  );
}

export function ChatMessageTime({ at, text }: { at: Date | string; text?: string }) {
  const { locale } = useChatUi();
  const label = text ?? formatChatTime(at, locale);
  if (!label) return null;
  return (
    <time
      dateTime={typeof at === "string" ? at : at.toISOString()}
      title={formatChatDateTime(at, locale)}
      className="select-none text-[11px] text-muted-foreground/70"
    >
      {label}
    </time>
  );
}

/** The pill the message's action buttons sit in. */
export function ChatMessageActions({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "inline-flex overflow-hidden rounded-lg border border-border/50 bg-muted/50 shadow-sm backdrop-blur-sm [&>*+*]:border-border/50 [&>*+*]:border-l",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function ChatMessageAction({
  label,
  destructive = false,
  ...props
}: ComponentProps<typeof Button> & { label: string; destructive?: boolean }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={label}
      title={label}
      className={cn(
        "h-7 rounded-none border-0 px-2 [&_svg]:size-3.5",
        destructive
          ? "text-destructive hover:bg-destructive/10 hover:text-destructive"
          : "hover:bg-background/80",
      )}
      {...props}
    />
  );
}

/** Copies `text`, confirming in place. A host that copies itself passes `onCopy`. */
export function ChatCopyAction({
  text,
  copied: controlled,
  onCopy,
}: {
  text?: string;
  copied?: boolean;
  onCopy?: () => void;
}) {
  const { labels } = useChatUi();
  const [own, setOwn] = useState(false);
  const copied = controlled ?? own;
  useEffect(() => {
    if (!own) return;
    const timer = window.setTimeout(() => setOwn(false), 2_000);
    return () => window.clearTimeout(timer);
  }, [own]);
  const copy = async () => {
    if (onCopy) {
      onCopy();
      return;
    }
    try {
      await navigator.clipboard.writeText(text ?? "");
      setOwn(true);
    } catch {
      // Clipboard unavailable (permissions / insecure context): claim nothing.
    }
  };
  return (
    <ChatMessageAction label={copied ? labels.copied : labels.copy} onClick={copy}>
      {copied ? <CheckIcon className="text-primary" /> : <CopyIcon />}
    </ChatMessageAction>
  );
}
