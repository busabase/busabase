"use client";

import type { NodeVO } from "busabase-contract/types";
import { Globe, Lock } from "lucide-react";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { nodeIconForType } from "../helpers/node-icons";

interface NodePreviewProps {
  node: Pick<NodeVO, "name" | "type"> &
    Partial<
      Pick<
        NodeVO,
        "createdAt" | "updatedAt" | "explicitVisibility" | "shared" | "sharedViaAncestor"
      >
    >;
}

// Key only the displayed snapshot so an equivalent tree rebuild can reuse NavMain.
export function nodePreview({
  name,
  type,
  createdAt,
  updatedAt,
  explicitVisibility,
  shared,
  sharedViaAncestor,
}: NodePreviewProps["node"]) {
  const node = { name, type, createdAt, updatedAt, explicitVisibility, shared, sharedViaAncestor };
  return { preview: () => <NodePreview node={node} />, previewKey: JSON.stringify(node) };
}

// Only use the row snapshot. Recent and filtered lists omit some of these facts.
function NodePreview({ node }: NodePreviewProps) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const Icon = nodeIconForType(node.type);
  const restricted = node.explicitVisibility === "private";
  const shareLabel = node.shared
    ? messages.share.linkLabel
    : node.sharedViaAncestor
      ? messages.share.previewViaParent
      : undefined;
  const timeFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });

  return (
    <div className="grid gap-2 text-xs text-muted-foreground" data-node-preview="">
      <div className="flex items-start gap-2 text-sm font-medium leading-5 text-popover-foreground">
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{node.name}</span>
      </div>
      {node.createdAt && node.updatedAt && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt>{messages.common.created}</dt>
          <dd className="text-right">{timeFormat.format(new Date(node.createdAt))}</dd>
          <dt>{messages.common.updated}</dt>
          <dd className="text-right">{timeFormat.format(new Date(node.updatedAt))}</dd>
        </dl>
      )}
      {(restricted || shareLabel) && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 border-t pt-2">
          {restricted && (
            <span className="flex items-center gap-1">
              <Lock aria-hidden className="size-3.5 shrink-0" />
              {messages.share.previewRestricted}
            </span>
          )}
          {shareLabel && (
            <span className="flex items-center gap-1">
              <Globe aria-hidden className="size-3.5 shrink-0" />
              {shareLabel}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
