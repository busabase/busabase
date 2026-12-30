"use client";

import { keepMarkdownLineBreaks } from "openlib/utils/markdown-preview";
import type { ComponentProps } from "react";
import { mdComponents } from "../../dashboard/components/field-preview";
import { LazyStreamdown } from "../../dashboard/components/lazy-streamdown";

/** A heading somebody writes stays smaller than the title of the task. */
const COMPONENTS: ComponentProps<typeof LazyStreamdown>["components"] = {
  ...mdComponents,
  h1: mdComponents.h3,
  h2: mdComponents.h4,
  h3: mdComponents.h5,
};

/** What a task says, written in Markdown like a document. */
export function TaskText({ children }: { children: string }) {
  return (
    <div className="min-w-0 break-words text-sm leading-6 [word-break:break-word] [&_a]:underline [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
      <LazyStreamdown components={COMPONENTS}>{keepMarkdownLineBreaks(children)}</LazyStreamdown>
    </div>
  );
}
