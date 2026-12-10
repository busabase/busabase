"use client";

import { cn } from "kui/utils";
import type { ReactNode } from "react";

/** One input-footer geometry across Buda, native ACP, and workspace panels. */
export function AcpComposerFooter({
  leading,
  trailing,
  className,
}: {
  leading: ReactNode;
  trailing: ReactNode;
  className?: string;
}) {
  return (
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
  );
}
