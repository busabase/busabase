"use client";

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { BaseFieldVO, RecordVO } from "busabase-contract/types";
import { Button } from "kui/button";
import { Dialog, DialogTitle } from "kui/dialog";
import { FolderUp, Pencil, Sparkles } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useSearch } from "wouter";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import { mergeSearchIntoHref } from "../helpers/link-search";
import { useSkillCell } from "../hooks/use-skill-cell";
import { useIsAnonymousVisitor } from "../visitor-context";
import { DialogContent } from "./localized-dialog-content";
import { SkillAgentPromptsTab, type SkillPromptTarget, SkillView } from "./node-detail-views";
import { NodeDetailSkeleton } from "./skeletons";

/** The scenario that writes a cell's skill from scratch — see `node-agent-prompts`. */
const WRITE_PROMPT_KEY = "skill-cell-write";

interface Props {
  field: BaseFieldVO;
  orpc: BusabaseQueryUtils;
  record: RecordVO;
}

type SkillCell = ReturnType<typeof useSkillCell>;

const useSkillCellTarget = (cell: SkillCell, field: BaseFieldVO) => {
  const { fieldName, record, recordTitle } = cell;
  return useMemo<SkillPromptTarget>(
    () => ({
      nodeId: record.base.nodeId,
      nodeName: record.base.name,
      nodeType: "base",
      scope: {
        kind: "cell",
        fieldName,
        fieldSlug: field.slug,
        fieldType: field.type,
        recordId: record.id,
        recordTitle,
      },
      promptField: { baseId: record.base.id, fieldId: field.id },
    }),
    [field.id, field.slug, field.type, fieldName, record.base, record.id, recordTitle],
  );
};

/**
 * A `skill` cell, opened. The same view a Skill node opens on — Overview, Agent
 * prompts, Files — fed with this cell's files instead of a node's.
 */
function SkillCellBody({ cell, field, orpc }: { cell: SkillCell } & Omit<Props, "record">) {
  const target = useSkillCellTarget(cell, field);
  if (cell.files.length === 0) {
    return cell.loading ? (
      <NodeDetailSkeleton variant="skill" />
    ) : (
      <EmptySkillCell cell={cell} orpc={orpc} target={target} />
    );
  }
  return (
    <SkillView hideActions orpc={orpc} promptTarget={target} slug={null} source={cell.source} />
  );
}

function EmptySkillCell({
  cell,
  orpc,
  target,
}: {
  cell: SkillCell;
  orpc: BusabaseQueryUtils;
  target: SkillPromptTarget;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const copy = messages.recordView.skill;
  const inputRef = useRef<HTMLInputElement>(null);
  const [asking, setAsking] = useState(false);

  if (asking) {
    return (
      <div className="flex h-full min-h-0 flex-col overflow-auto px-4 pb-4">
        <SkillAgentPromptsTab
          focusPrompt={{ key: WRITE_PROMPT_KEY, nonce: 1 }}
          orpc={orpc}
          target={target}
        />
      </div>
    );
  }

  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    try {
      const saved = await cell.uploadFolder(Array.from(list));
      if (saved) {
        toast.success(
          saved.status === "merged"
            ? messages.nodeSettings.saved
            : messages.nodeSettings.changeRequestSubmitted,
        );
      }
    } catch (error) {
      toast.error(presentCoreError(messages, locale, error, messages.recordView.uploadFailed));
    }
  };

  return (
    <div
      className="flex h-full min-h-[20rem] flex-col items-center justify-center gap-4 p-8 text-center"
      data-testid="skill-cell-empty"
    >
      <h2 className="font-semibold text-base">{copy.emptyTitle}</h2>
      <p className="max-w-md text-muted-foreground text-sm leading-6">{copy.emptyBody}</p>
      {cell.canEdit ? (
        <div className="flex flex-wrap justify-center gap-2">
          <Button onClick={() => setAsking(true)} size="sm">
            <Sparkles aria-hidden className="size-4" />
            {copy.askAi}
          </Button>
          <Button
            disabled={cell.uploading}
            onClick={() => inputRef.current?.click()}
            size="sm"
            variant="outline"
          >
            <FolderUp aria-hidden className="size-4" />
            {cell.uploading ? messages.recordView.uploading : copy.uploadFolder}
          </Button>
          <input
            aria-label={copy.uploadFolder}
            className="hidden"
            data-testid="skill-cell-folder-input"
            multiple
            onChange={(event) => {
              void upload(event.target.files);
              event.target.value = "";
            }}
            ref={(element) => {
              inputRef.current = element;
              // React has no prop for it; without it the picker takes files, not a folder.
              element?.setAttribute("webkitdirectory", "");
            }}
            type="file"
          />
        </div>
      ) : null}
    </div>
  );
}

/** On a record page: the skill itself, right where the field is. */
export function SkillCellPanel(props: Props) {
  const cell = useSkillCell(props);
  return (
    <div
      className="h-[36rem] overflow-hidden rounded-xl border bg-background"
      data-testid="skill-cell-panel"
    >
      <SkillCellBody cell={cell} field={props.field} orpc={props.orpc} />
    </div>
  );
}

/** From a table, card or preview: the skill in a dialog the size a record opens in. */
export function SkillCellDialog({
  onClose,
  onClosed,
  ...props
}: Props & {
  onClose: () => void;
  /** After the dialog has gone, when focus may leave it. */
  onClosed: () => void;
}) {
  const messages = useCoreI18n();
  const currentSearch = useSearch();
  const isAnonymous = useIsAnonymousVisitor();
  const cell = useSkillCell(props);
  const { record } = cell;
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent
        aria-describedby={undefined}
        className="flex h-[90dvh] w-[calc(100vw-2rem)] max-w-[1280px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1280px]"
        data-testid="skill-cell-dialog"
        // A dialog renders inside the table's React tree: without this, a click in
        // it would also select the grid cell, and its keys would edit the grid.
        onClick={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
        onDoubleClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        onPaste={(event) => event.stopPropagation()}
      >
        <header className="flex min-h-14 shrink-0 items-center gap-3 border-border/60 border-b px-4 pr-12 sm:px-6 sm:pr-12">
          <DialogTitle className="min-w-0 flex-1 truncate text-sm">
            {cell.summary.name ?? cell.fieldName}
            <span className="ml-2 font-normal text-muted-foreground">{cell.recordTitle}</span>
          </DialogTitle>
          {cell.canEdit && !isAnonymous && cell.files.length > 0 ? (
            <Link
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 font-medium text-muted-foreground text-xs hover:bg-muted/60 hover:text-foreground"
              href={mergeSearchIntoHref(
                `/base/${record.base.slug}/${record.id}/edit`,
                currentSearch,
              )}
            >
              <Pencil aria-hidden size={14} />
              {messages.recordView.skill.manageFiles}
            </Link>
          ) : null}
        </header>
        <div className="min-h-0 flex-1">
          <SkillCellBody cell={cell} field={props.field} orpc={props.orpc} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
