"use client";

import { type ComponentProps, lazy, Suspense } from "react";
import type { Streamdown as StreamdownComponent } from "streamdown";

// Streamdown brings KaTeX, Shiki and its Markdown pipeline with it (~150 KB gzipped). Imported
// statically it sat in the chunk every workspace page downloads, though only a folder README
// or a Markdown field ever renders it. Loaded the first time one does; until then the raw
// Markdown shows in the same place, so nothing is blank or jumps far.
const Streamdown = lazy(async () => ({ default: (await import("streamdown")).Streamdown }));

type Props = ComponentProps<typeof StreamdownComponent> & { children: string };

export function LazyStreamdown(props: Props) {
  return (
    <Suspense fallback={<div className="whitespace-pre-wrap">{props.children}</div>}>
      <Streamdown {...props} />
    </Suspense>
  );
}
