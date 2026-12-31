"use client";

import { type ComponentProps, lazy, type ReactNode, Suspense } from "react";
import type { Streamdown as StreamdownComponent } from "streamdown";
import { placeMarks, showTypedTags, showUnknownTags } from "../helpers/markdown-plugins";

type StreamdownProps = ComponentProps<typeof StreamdownComponent>;

// Streamdown brings KaTeX, Shiki and its Markdown pipeline with it (~150 KB gzipped). Imported
// statically it sat in the chunk every workspace page downloads, though only formatted text
// ever renders it. Loaded the first time some does; until then the raw Markdown shows in the
// same place, so nothing is blank or jumps far.
const Streamdown = lazy(async () => {
  const { defaultRehypePlugins, defaultRemarkPlugins, Streamdown } = await import("streamdown");
  const { gfm, ...remark } = defaultRemarkPlugins;
  const [plugin] = Array.isArray(gfm) ? gfm : [gfm];
  const markdown = [
    // "3~5 days, 10~20 people" is no deleted text; that takes two on each side.
    [plugin, { singleTilde: false }],
    ...Object.values(remark),
  ];
  const plugins = [...markdown, showUnknownTags] as StreamdownProps["remarkPlugins"];
  const typedPlugins = [...markdown, showTypedTags] as StreamdownProps["remarkPlugins"];
  const rehypePlugins = [...Object.values(defaultRehypePlugins), placeMarks];
  return {
    default: ({ isTyped, ...props }: StreamdownProps & Pick<Props, "isTyped">) => (
      <Streamdown
        rehypePlugins={rehypePlugins}
        remarkPlugins={isTyped ? typedPlugins : plugins}
        {...props}
      />
    ),
  };
});

type Props = Omit<StreamdownProps, "children"> & {
  children: string;
  /** What shows until it is loaded, when that is not the text itself. */
  fallback?: ReactNode;
  /** Somebody typed it into a box: a tag in it is a word, not HTML. */
  isTyped?: boolean;
};

export function LazyStreamdown({ fallback, ...props }: Props) {
  return (
    <Suspense fallback={fallback ?? <div className="whitespace-pre-wrap">{props.children}</div>}>
      <Streamdown {...props} />
    </Suspense>
  );
}
