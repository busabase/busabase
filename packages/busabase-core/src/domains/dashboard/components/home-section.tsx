"use client";

import { ChevronRight } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import type { ReactNode } from "react";
import { useHrefWithCurrentSearch } from "../helpers/link-search";

export function HomeSection({
  action,
  children,
  count,
  name,
  title,
}: {
  action?: ReactNode;
  children: ReactNode;
  /** Optional running total shown beside the title (e.g. "22 pending"). */
  count?: string;
  /** Stable hook for tests, mirroring `data-dashboard-scroll` elsewhere — the
   * section's heading is localized, and its wrapper is nested inside HomeView's
   * own `<section>`, so neither is a reliable selector. */
  name: string;
  title: string;
}) {
  return (
    <section className="min-w-0" data-home-section={name}>
      <div className="mb-1.5 flex min-w-0 items-center justify-between gap-3 px-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="min-w-0 truncate font-medium text-muted-foreground text-xs">{title}</h2>
          {count ? (
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground/70">{count}</span>
          ) : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** "Review all" / "View all activity" — the escape hatch from a preview to its full page. */
export function HomeSectionLink({ href, label }: { href: string; label: string }) {
  const resolvedHref = useHrefWithCurrentSearch(href);

  return (
    <Link
      className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 font-medium text-muted-foreground text-xs transition-colors hover:bg-accent/40 hover:text-foreground"
      href={resolvedHref}
    >
      {label}
      <ChevronRight aria-hidden="true" size={13} />
    </Link>
  );
}
