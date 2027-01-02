"use client";

import { cn } from "kui/utils";
import { BracesIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useChatUi } from "./labels";

/**
 * A tool's formatted body with a corner toggle to the exact input and output.
 * With no formatted body the raw view is all there is, so no toggle is shown.
 */
export function ChatToolDetails({
  formatted,
  raw,
  testId,
}: {
  formatted?: ReactNode;
  /** Built only while shown: raw payloads can be megabytes. */
  raw: () => ReactNode;
  testId?: string;
}) {
  const { labels } = useChatUi();
  const [showRaw, setShowRaw] = useState(false);
  if (formatted === undefined || formatted === null) return raw();
  return (
    <>
      <button
        type="button"
        data-testid={testId}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setShowRaw((previous) => !previous);
        }}
        aria-pressed={showRaw}
        title={showRaw ? labels.showFormatted : labels.showRaw}
        className={cn(
          "absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-[10px] transition-colors",
          showRaw
            ? "bg-primary/10 text-primary hover:bg-primary/15"
            : "text-muted-foreground/70 hover:bg-muted hover:text-foreground",
        )}
      >
        <BracesIcon aria-hidden="true" className="size-3" />
        {labels.raw}
      </button>
      {showRaw ? raw() : formatted}
    </>
  );
}
