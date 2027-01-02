"use client";

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { Skeleton } from "kui/skeleton";
import { CalendarDays, ChevronRight, List } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { type ReactNode, useEffect, useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { useKeepFocus } from "../../dashboard/hooks/use-keep-focus";
import { useWaiting } from "../../waiting/hooks/use-waiting";
import { countKind, numbersOf } from "../../waiting/utils/waiting-view";
import { useTaskCopy } from "../hooks/use-task-copy";
import { taskLayoutHref, useTaskLayout } from "../hooks/use-task-layout";
import { TaskProblem } from "./task-parts";

/** What the two lists of the task page have in common. */

export function Frame({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const keepFocus = useKeepFocus<HTMLElement>();
  return (
    <section
      className="h-full min-h-0 overflow-y-auto outline-none"
      data-dashboard-scroll="tasks"
      ref={keepFocus}
      tabIndex={-1}
    >
      <div
        className={`mx-auto grid w-full gap-5 px-4 py-5 md:px-6 ${wide ? "max-w-6xl" : "max-w-4xl"}`}
      >
        {children}
      </div>
    </section>
  );
}

/** The last row of the last page was dealt with: that page is not there any more. */
export function useStayOnPage(
  page: number,
  totalPages: number,
  setPage: (page: number) => void,
): void {
  useEffect(() => {
    if (totalPages > 0 && page > totalPages) setPage(totalPages);
  }, [page, setPage, totalPages]);
}

export function LoadingRows() {
  const messages = useCoreI18n();
  return (
    <div aria-busy aria-label={messages.common.loadingPlain} className="grid gap-2" role="status">
      {["a", "b", "c"].map((key) => (
        <Skeleton className="h-16 w-full rounded-lg" key={key} />
      ))}
    </div>
  );
}

export function LoadProblem({
  error,
  onRetry,
  otherwise,
}: {
  error: unknown;
  onRetry: () => void;
  /** What could not be loaded, when it is not tasks. */
  otherwise?: string;
}) {
  const messages = useCoreI18n();
  const { copy, whyFailed } = useTaskCopy();
  return (
    <TaskProblem>
      {whyFailed(error, otherwise ?? copy.loadFailed)}{" "}
      <button className="underline underline-offset-2" onClick={onRetry} type="button">
        {messages.common.retry}
      </button>
    </TaskProblem>
  );
}

export function Section({
  children,
  count,
  name,
  title,
}: {
  children: ReactNode;
  count: number;
  name: string;
  title: ReactNode;
}) {
  return (
    <section className="grid gap-2" data-task-section={name}>
      <h2 className="flex items-baseline gap-2 font-semibold text-sm">
        <span>{title}</span>
        <span className="font-normal text-muted-foreground text-xs tabular-nums">{count}</span>
      </h2>
      {children}
    </section>
  );
}

/** Not the viewer's to do, so it is only a line until they want to look. */
export function Folded({
  children,
  count,
  name,
  title,
}: {
  children: ReactNode;
  count: number;
  name: string;
  title: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="grid gap-2" data-task-section={name}>
      <h2>
        <button
          aria-expanded={open}
          className="flex w-full items-center gap-2 rounded-lg border border-border/70 bg-muted/25 px-4 py-2.5 text-left font-semibold text-sm transition-colors hover:bg-muted/50"
          onClick={() => setOpen(!open)}
          type="button"
        >
          {title}
          <span className="font-normal text-muted-foreground text-xs tabular-nums">{count}</span>
          <ChevronRight
            aria-hidden
            className={`ml-auto text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
            size={15}
          />
        </button>
      </h2>
      {open ? children : null}
    </section>
  );
}

/** The space's tasks, and the reader's own. Each says how many of them wait: all that the Inbox has. */
export function TaskTabs({
  active,
  orpc,
}: {
  active: "space" | "personal";
  orpc: BusabaseQueryUtils;
}) {
  const { copy } = useTaskCopy();
  const { data: waiting } = useWaiting(orpc);
  const all = numbersOf(waiting).tasks;
  const personal = waiting ? countKind(waiting.needsYou, "personal_task") : 0;
  const tabs = [
    { count: all && all - personal, key: "space", href: "/tasks", label: copy.tabSpace },
    {
      count: all && personal,
      key: "personal",
      href: "/tasks/personal",
      label: copy.tabPersonal,
    },
  ];
  return (
    <nav aria-label={copy.title} className="flex items-center gap-1">
      {tabs.map(({ count, href, key, label }) => (
        <Link
          aria-current={key === active ? "page" : undefined}
          className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-3 font-medium text-sm transition-colors ${
            key === active
              ? "border-border/60 bg-muted/70 text-foreground"
              : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          }`}
          data-task-tab={key}
          href={href}
          key={key}
        >
          {label}
          {count ? <span className="font-mono text-muted-foreground text-xs">{count}</span> : null}
        </Link>
      ))}
    </nav>
  );
}

/** The same tasks as rows, or on their days. */
export function LayoutSwitch({ path }: { path: string }) {
  const { copy } = useTaskCopy();
  const active = useTaskLayout();
  const layouts = [
    { key: "list", icon: List, label: copy.layoutList },
    { key: "calendar", icon: CalendarDays, label: copy.layoutCalendar },
  ] as const;
  return (
    <div className="inline-flex h-9 shrink-0 items-center gap-0.5 rounded-md border border-border/70 p-0.5">
      {layouts.map(({ icon: Icon, key, label }) => (
        <Link
          aria-current={key === active ? "true" : undefined}
          className={`inline-flex h-full items-center gap-1.5 rounded px-2.5 text-xs transition-colors ${
            key === active
              ? "bg-muted font-medium text-foreground"
              : "text-muted-foreground hover:text-foreground"
          }`}
          data-task-layout={key}
          href={taskLayoutHref(path, key)}
          key={key}
        >
          <Icon aria-hidden size={14} />
          {label}
        </Link>
      ))}
    </div>
  );
}
