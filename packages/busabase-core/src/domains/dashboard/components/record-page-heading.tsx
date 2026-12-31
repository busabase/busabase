"use client";

import type { RecordVO } from "busabase-contract/types";
import { ChevronRight } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { fmt, useCoreLocale } from "../../../i18n";
import { recordToolbarMessages } from "../../../i18n/record-toolbar";
import type { BusabaseBreadcrumbItem } from "../helpers/view-types";
import { useIsAnonymousVisitor } from "../visitor-context";

interface RecordPageHeadingProps {
  record: RecordVO | null;
  title: string;
  breadcrumbs?: BusabaseBreadcrumbItem[];
  onReturn?: () => void;
}

/** Keep the page heading focused on the record and its immediate parent Base.
 * Deeper folders remain available through the regular Dashboard navigation. */
export function RecordPageHeading({
  record,
  title,
  breadcrumbs,
  onReturn,
}: RecordPageHeadingProps) {
  const copy = recordToolbarMessages[useCoreLocale()];
  const isAnon = useIsAnonymousVisitor();
  const baseItem = breadcrumbs?.find((item) => item.isNode);

  if (!record || !baseItem || !onReturn || isAnon) {
    return (
      <span className="block min-w-0 truncate font-medium text-sm" title={title}>
        {title}
      </span>
    );
  }
  const base = baseItem.label || record.base.name;
  return (
    <nav
      aria-label={copy.location}
      className="flex min-w-0 items-center gap-1 px-1 text-sm"
      data-testid="record-page-heading"
    >
      {baseItem.href ? (
        <Link
          className="flex h-8 min-w-0 max-w-[40%] items-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-sm:h-11"
          href={baseItem.href}
          onClick={(event) => {
            // Wouter leaves modified clicks to the browser. For normal clicks
            // use the same guarded history and focus restoration as Back.
            event.preventDefault();
            onReturn();
          }}
          title={fmt(copy.back, { name: base })}
        >
          <span className="truncate">{base}</span>
        </Link>
      ) : (
        <span className="max-w-[40%] truncate text-muted-foreground" title={base}>
          {base}
        </span>
      )}
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span
        aria-current="page"
        className="min-w-0 truncate font-medium text-foreground"
        data-topbar-current-item=""
        title={title}
      >
        {title}
      </span>
    </nav>
  );
}
