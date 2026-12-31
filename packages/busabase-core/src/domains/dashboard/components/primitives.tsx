import { Dialog, DialogContent, DialogDescription, DialogTitle } from "kui/dialog";
import type { LucideIcon } from "lucide-react";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  PanelRightClose,
  PanelRightOpen,
  PenLine,
  X,
} from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import type { ReactNode, RefObject } from "react";
import { useRef } from "react";
import { useCoreI18n } from "../../../i18n";
import { changeRequestStatusLabel, statusTone } from "../helpers/change-request";
import { useHrefWithCurrentSearch } from "../helpers/link-search";

export function CheckboxBadge({ checked }: { checked: boolean }) {
  const messages = useCoreI18n();

  return (
    <span
      className={`inline-flex w-fit items-center gap-1 rounded-full border px-2 py-0.5 font-medium text-xs ${
        checked
          ? "border-merged/35 bg-merged/17 text-merged-strong dark:text-merged-soft"
          : "border-border bg-muted/40 text-muted-foreground"
      }`}
    >
      {checked ? <Check size={12} /> : <X size={12} />}
      {checked ? messages.common.yes : messages.common.no}
    </span>
  );
}

// Controlled: the open state + toggle live in the detail header (shared by the
// record and change-request detail views), so collapsing also widens the main
// column via the `[1fr auto]` grid.
export function BusabaseSidePanel({ children, open }: { children: ReactNode; open: boolean }) {
  return (
    <aside
      className={`min-w-0 space-y-3 transition-[width] duration-200 lg:sticky lg:top-4 lg:self-start ${
        open ? "w-full lg:w-72 xl:w-80" : "w-full lg:w-12"
      }`}
    >
      {open ? (
        <div className="min-w-0 space-y-3">{children}</div>
      ) : (
        <div className="hidden flex-col items-center gap-2 pt-1 lg:flex">
          <span className="size-2 rounded-full bg-muted-foreground/40" />
          <span className="size-2 rounded-full bg-muted-foreground/25" />
          <span className="size-2 rounded-full bg-muted-foreground/25" />
        </div>
      )}
    </aside>
  );
}

// Shared rail collapse/expand toggle, placed in the detail header (xl only).
export function RailToggleButton({ onToggle, open }: { onToggle: () => void; open: boolean }) {
  const messages = useCoreI18n();
  const label = open ? messages.sidePanel.collapse : messages.sidePanel.open;

  return (
    <button
      aria-label={label}
      className="hidden size-8 items-center justify-center rounded-md border border-border/60 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground xl:flex"
      onClick={onToggle}
      title={label}
      type="button"
    >
      {open ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
    </button>
  );
}

// `quiet` renders a low-chrome, Linear-style rail section: no card box, an
// sentence-case muted label, and a top divider between sections (used by the record
// detail rail). The default boxed style is kept for other panels (CR / schema).
export function SidebarPanel({
  action,
  children,
  quiet = false,
  title,
}: {
  action?: ReactNode;
  children: ReactNode;
  quiet?: boolean;
  title: string;
}) {
  return (
    <section
      className={
        quiet
          ? "min-w-0 border-border/60 border-t pt-4"
          : "min-w-0 rounded-lg border border-border/60 bg-background/70 p-4"
      }
    >
      <div className={`flex items-center justify-between gap-3 ${quiet ? "mb-3" : "mb-4"}`}>
        <div
          className={
            quiet
              ? "font-medium text-muted-foreground text-xs"
              : "inline-flex items-center gap-1.5 font-medium text-muted-foreground text-sm"
          }
        >
          {title}
          {quiet ? null : <ChevronRight className="rotate-90" size={13} />}
        </div>
        {action ?? null}
      </div>
      <div className="space-y-2.5">{children}</div>
    </section>
  );
}

export function SidebarRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-[124px_minmax(0,1fr)] items-center gap-3 text-sm">
      <div className="truncate text-muted-foreground">{label}</div>
      <div className="min-w-0 truncate text-muted-foreground text-xs">{value}</div>
    </div>
  );
}

export function ConfirmActionDialog({
  body,
  cancelLabel,
  confirmLabel,
  destructive = true,
  onCancel,
  onConfirm,
  open,
  pending,
  returnFocusRef,
  title,
}: {
  body: string;
  cancelLabel?: string;
  confirmLabel: string;
  destructive?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  open: boolean;
  pending?: boolean;
  returnFocusRef?: RefObject<HTMLElement | null>;
  title: string;
}) {
  const messages = useCoreI18n();
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !pending) onCancel();
      }}
      open={open}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-sm gap-0 overflow-y-auto rounded-lg bg-card p-4"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = returnFocusRef?.current ?? previousFocusRef.current;
          if (target?.isConnected) target.focus();
        }}
        onEscapeKeyDown={(event) => {
          if (pending) event.preventDefault();
        }}
        onInteractOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          previousFocusRef.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
          cancelButtonRef.current?.focus();
        }}
        showCloseButton={false}
      >
        <DialogTitle className="font-semibold text-base leading-normal">{title}</DialogTitle>
        <DialogDescription className="mt-2 text-muted-foreground text-sm leading-6">
          {body}
        </DialogDescription>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button
            className="rounded-md border border-border/70 bg-card px-3 py-1.5 font-medium text-sm transition-colors hover:bg-accent"
            disabled={pending}
            onClick={onCancel}
            ref={cancelButtonRef}
            type="button"
          >
            {cancelLabel ?? messages.common.cancel}
          </button>
          <button
            className={`rounded-md px-3 py-1.5 font-medium text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
              destructive
                ? "bg-rejected-strong text-background hover:bg-rejected-strong/90"
                : "bg-foreground text-background hover:bg-foreground/85"
            }`}
            disabled={pending}
            onClick={onConfirm}
            type="button"
          >
            {pending ? messages.common.working : confirmLabel}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function BackLink({ href, label }: { href: string; label: string }) {
  const hrefWithSearch = useHrefWithCurrentSearch(href);
  return (
    <Link
      className="inline-flex items-center gap-1.5 text-muted-foreground text-xs transition-colors hover:text-foreground"
      href={hrefWithSearch}
    >
      <ArrowLeft size={14} />
      {label}
    </Link>
  );
}

export function PropertyRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className="mt-0.5 break-all font-mono text-xs">{value}</div>
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const messages = useCoreI18n();

  return (
    <span className={`shrink-0 rounded-full px-2.5 py-1 font-medium text-xs ${statusTone(status)}`}>
      {changeRequestStatusLabel(status, messages)}
    </span>
  );
}

export function EmptyState({
  action,
  body,
  icon: Icon = PenLine,
  title,
}: {
  action?: ReactNode;
  body: string;
  /**
   * The glyph above the title. Defaults to `PenLine` — "there is nothing here,
   * go write something" — which is right for the authoring surfaces this
   * started on and wrong everywhere the empty state is not an invitation to
   * create. A governance screen reporting "nothing is publicly shared" is
   * reporting GOOD news, and a pencil there reads as a prompt to go and share
   * something. Optional so every existing caller keeps the pen.
   */
  icon?: LucideIcon;
  title: string;
}) {
  return (
    <div className="grid min-h-[460px] place-items-center p-10 text-center">
      <div>
        <div className="mx-auto grid size-14 place-items-center rounded-xl border bg-card">
          <Icon size={24} />
        </div>
        <h2 className="mt-4 font-semibold text-2xl">{title}</h2>
        <p className="mt-2 text-muted-foreground">{body}</p>
        {action ? <div className="mt-5">{action}</div> : null}
      </div>
    </div>
  );
}
