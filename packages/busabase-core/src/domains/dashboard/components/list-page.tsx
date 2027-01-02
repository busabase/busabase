"use client";

import { SPALink as Link } from "openlib/ui/dashboard";
import type { ReactNode } from "react";
import { useCoreI18n } from "../../../i18n";
import type { BusabaseListGroup } from "../helpers/view-types";
import { useKeepFocus } from "../hooks/use-keep-focus";
import { EmptyState } from "./primitives";
import { InboxListSkeleton } from "./skeletons";

/** The Inbox, the change requests and the comments: a bar of lists, and the rows of one. */
export function ListPage({
  empty,
  groups,
  header,
  toolbar,
  pagination,
  isLoading,
  isError,
  onRetry,
  errorBody,
}: {
  empty: ReactNode;
  groups: BusabaseListGroup[];
  /** Above the first row, also when there is none. */
  header?: ReactNode;
  toolbar?: ReactNode;
  /** Rendered in a sticky footer under the list — the shared paginator bar. */
  pagination?: ReactNode;
  /** True while the first page is still in flight — renders a skeleton, never the empty state (a "0 rows" empty state is otherwise indistinguishable from "still loading"). */
  isLoading?: boolean;
  /** True when the page query failed — renders a retry prompt instead of silently falling back to the empty state. */
  isError?: boolean;
  onRetry?: () => void;
  errorBody?: string;
}) {
  const messages = useCoreI18n();
  const keepFocus = useKeepFocus<HTMLDivElement>();
  const visibleGroups = groups.filter((group) =>
    typeof group.count === "number" ? group.count > 0 : Boolean(group.items),
  );

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {toolbar ? (
        <div
          className="flex min-h-12 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 overflow-hidden border-b px-3 py-2 sm:flex-nowrap sm:px-5"
          data-testid="list-toolbar"
        >
          {toolbar}
        </div>
      ) : null}
      <div
        className="min-h-0 flex-1 overflow-auto px-5 py-3 outline-none"
        ref={keepFocus}
        tabIndex={-1}
      >
        {isLoading || isError ? null : header}
        {isLoading ? (
          <InboxListSkeleton />
        ) : isError ? (
          <EmptyState
            action={
              <button
                className="inline-flex h-8 items-center rounded-md border border-border/70 px-3 font-medium text-xs transition-colors hover:bg-accent hover:text-foreground"
                onClick={() => onRetry?.()}
                type="button"
              >
                {messages.inbox.retry}
              </button>
            }
            body={errorBody ?? messages.inbox.loadFailedBody}
            title={messages.inbox.loadFailedTitle}
          />
        ) : visibleGroups.length > 0 ? (
          <div className="space-y-3">
            {visibleGroups.map((group, index) => (
              <div key={`${group.title ?? "list"}-${index}`}>
                {group.title ? (
                  <div className="rounded-md bg-muted/40 px-3 py-1.5 font-medium text-muted-foreground text-xs">
                    {group.title}
                    {typeof group.count === "number" ? (
                      <span className="ml-1 font-mono">{group.count}</span>
                    ) : null}
                  </div>
                ) : null}
                <div className="divide-y">{group.items}</div>
              </div>
            ))}
          </div>
        ) : (
          empty
        )}
      </div>
      {pagination ? <div className="border-t px-3 py-2 sm:px-5">{pagination}</div> : null}
    </section>
  );
}

/**
 * The lists of one page. Each address names its list, also the one the page opens
 * on: a link keeps the query of the open page (`mergeSearchIntoHref`), so a bare
 * path would lead back to the list that is open already.
 */
export function ListTabs<Key extends string>({
  active,
  label,
  tabs,
}: {
  active: Key;
  label: string;
  /** Without a `count` while it is not known: a 0 would be a claim. */
  tabs: readonly { count?: number; href: string; key: Key; label: string }[];
}) {
  return (
    <nav
      aria-label={label}
      className="flex h-8 min-w-0 flex-1 basis-full flex-nowrap items-center gap-1 overflow-x-auto [scrollbar-width:none] sm:basis-0 [&::-webkit-scrollbar]:hidden"
      data-testid="list-tabs"
    >
      {tabs.map(({ count, href, key, label: name }) => (
        <Link
          aria-current={key === active ? "page" : undefined}
          className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2.5 font-medium text-xs transition-colors ${
            key === active
              ? "border-border/60 bg-muted/70 text-foreground"
              : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          }`}
          data-list={key}
          href={href}
          key={key}
        >
          <span>{name}</span>
          {count === undefined ? null : (
            <span className="font-mono text-[11px] text-muted-foreground">{count}</span>
          )}
        </Link>
      ))}
    </nav>
  );
}
