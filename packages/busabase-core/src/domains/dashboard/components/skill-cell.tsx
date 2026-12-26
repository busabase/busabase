"use client";

import type { BaseFieldVO, RecordVO } from "busabase-contract/types";
import { cn } from "kui/utils";
import { Plus, Sparkles } from "lucide-react";
import { lazy, type MouseEvent, type ReactNode, Suspense, useRef, useState } from "react";
import { fmt, useCoreI18n } from "../../../i18n";
import { useCanEditSkillCell, useSkillCellSummary } from "../hooks/use-skill-cell";
import { useDashboardOrpc } from "../orpc-context";
import { DriveFieldTree } from "./drive-field-tree";
import { NodeDetailSkeleton } from "./skeletons";

// The Skill view brings the whole file browser and prompt catalogue with it, and
// it imports the field previews this file is part of. Loaded when one is opened.
const SkillCellDialog = lazy(() =>
  import("./skill-cell-view").then((module) => ({ default: module.SkillCellDialog })),
);
const SkillCellPanel = lazy(() =>
  import("./skill-cell-view").then((module) => ({ default: module.SkillCellPanel })),
);

/**
 * A `skill` value where space is small: its name and one-line description, or —
 * for someone who can write one — a quiet "+" when there is none yet. Clicking
 * opens the skill. Without a record to act on (a lookup, a diff) it only reads.
 */
export function SkillCellValue({
  className,
  field,
  offerStart = false,
  record,
  value,
}: {
  className?: string;
  field: BaseFieldVO;
  /** Show a "+" in an empty cell to someone who can fill it (the table does). */
  offerStart?: boolean;
  record?: RecordVO;
  value: unknown;
}) {
  const messages = useCoreI18n();
  const orpc = useDashboardOrpc();
  const { name, description, fileCount } = useSkillCellSummary(value);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const canEdit = useCanEditSkillCell(record);
  const interactive = Boolean(record && orpc);
  const empty = fileCount === 0;

  if (empty && !(interactive && offerStart && canEdit)) {
    return <span className="text-muted-foreground">-</span>;
  }

  const label = name ?? fmt(messages.recordView.skill.fileCount, { count: fileCount });
  const content = empty ? (
    <>
      <Plus aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate text-xs">{messages.recordView.skill.askAi}</span>
    </>
  ) : (
    <>
      <Sparkles aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate font-medium text-foreground text-sm">{label}</span>
      {description ? (
        <span className="min-w-0 shrink-[999] truncate text-muted-foreground text-xs">
          {description}
        </span>
      ) : null}
    </>
  );
  const layout = "flex min-w-0 max-w-full items-center gap-1.5 py-1 text-left";
  if (!interactive) {
    return (
      <span className={cn(layout, className)} title={description ?? label}>
        {content}
      </span>
    );
  }
  return (
    <>
      <button
        aria-haspopup="dialog"
        aria-label={
          empty
            ? messages.recordView.skill.emptyTitle
            : `${messages.recordView.skill.open} · ${label}`
        }
        className={cn(
          layout,
          "rounded outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring",
          empty &&
            "text-muted-foreground opacity-0 transition-opacity hover:no-underline focus-visible:opacity-100 group-focus-within/cell:opacity-100 group-hover/cell:opacity-100 [@media(hover:none)]:opacity-100",
          className,
        )}
        data-testid="skill-cell-trigger"
        onClick={(event: MouseEvent) => {
          event.stopPropagation();
          setOpen(true);
        }}
        onDoubleClick={(event) => event.stopPropagation()}
        ref={trigger}
        title={description ?? label}
        type="button"
      >
        {content}
      </button>
      {open && record && orpc ? (
        <Suspense fallback={null}>
          <SkillCellDialog
            field={field}
            onClose={() => setOpen(false)}
            onClosed={() => trigger.current?.focus({ preventScroll: true })}
            orpc={orpc}
            record={record}
          />
        </Suspense>
      ) : null}
    </>
  );
}

/** A `skill` value on the record page: the whole skill, open. */
export function SkillCellDetail({
  field,
  heading,
  record,
  value,
}: {
  field: BaseFieldVO;
  heading: ReactNode;
  record: RecordVO;
  value: unknown;
}) {
  const orpc = useDashboardOrpc();
  if (!orpc) return <DriveFieldTree heading={heading} value={value} />;
  return (
    <div className="min-w-0 space-y-2">
      {heading}
      <Suspense fallback={<NodeDetailSkeleton variant="skill" />}>
        <SkillCellPanel field={field} orpc={orpc} record={record} />
      </Suspense>
    </div>
  );
}
