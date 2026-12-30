import { hasApiKeyLevel } from "busabase-contract/access-control/api-key-level";
import { Dialog } from "kui/dialog";
import { type ComponentProps, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import { AgentPanelHandoffContext } from "../agent-integration-context";
import type { RecordNavigationState } from "../hooks/use-record-navigation";
import { useIsAnonymousVisitor } from "../visitor-context";
import { DialogContent } from "./localized-dialog-content";
import { RecordDialogToolbar } from "./record-dialog-toolbar";
import { RecordNavigationSkeleton } from "./record-navigation-skeleton";
import { RecordShareDialog } from "./record-share-dialog";
import { RecordDetailView } from "./record-views";
import { NodeDetailSkeleton } from "./skeletons";
import { useWorkspacePermissionLevel } from "./split-submit-button";

interface RecordDetailDialogProps extends ComponentProps<typeof RecordDetailView> {
  onClose: () => void;
  onArchived: () => void;
  onDeleteSubmitted: (recordId: string, changeRequestId: string) => Promise<void>;
  deletePending: boolean;
  navigation?: RecordNavigationState;
  returnFocusTo: HTMLElement | null;
  error?: string | null;
  isLoading?: boolean;
}

export function RecordDetailDialog({
  onClose,
  onArchived,
  onDeleteSubmitted,
  deletePending,
  navigation,
  returnFocusTo,
  error,
  isLoading = false,
  ...detailProps
}: RecordDetailDialogProps) {
  const { record, baseSlug, client, basePermissionLevel, onReverted } = detailProps;
  const [open, setOpen] = useState(true);
  const [panelOpen, setPanelOpen] = useState(true);
  const [shareTrigger, setShareTrigger] = useState<HTMLButtonElement | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteInFlight = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  const currentId = useRef(record?.id);
  useLayoutEffect(() => {
    currentId.current = record?.id;
    setShareTrigger(null);
    return () => {
      currentId.current = undefined;
    };
  }, [record?.id]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const isAnon = useIsAnonymousVisitor();
  const workspacePermission = useWorkspacePermissionLevel();
  const canDelete =
    !isAnon &&
    record &&
    hasApiKeyLevel(
      basePermissionLevel ?? record.base.viewerPermissionLevel ?? workspacePermission,
      "changeRequest",
    );

  const deleteRecord = async () => {
    if (!canDelete || deleteInFlight.current || navigation?.isNavigating || deletePending) return;
    let archived: boolean;
    let changeRequestId: string | null = null;
    deleteInFlight.current = true;
    setDeleting(true);
    try {
      // Omit autoMerge so the server resolves the actor's current grant on this Base.
      const result = await client.createDeleteChangeRequest(record.id);
      archived = result.materialized;
      if (!result.materialized) changeRequestId = result.id;
      if (archived) {
        if (currentId.current === record.id) onArchived();
        toast.success(messages.recordView.deleted);
      } else {
        toast.success(messages.recordView.deletePendingReview, { position: "bottom-center" });
      }
    } catch (error) {
      const denied =
        error &&
        typeof error === "object" &&
        (("code" in error && error.code === "FORBIDDEN") ||
          ("status" in error && error.status === 403));
      toast.error(
        denied
          ? messages.recordView.deleteDenied
          : presentCoreError(messages, locale, error, messages.recordView.failedSaveChangeRequest),
      );
      return;
    } finally {
      deleteInFlight.current = false;
      setDeleting(false);
    }
    // A refresh failure must never make a successful submission retryable.
    try {
      if (archived) await onReverted?.();
      else if (changeRequestId) await onDeleteSubmitted(record.id, changeRequestId);
    } catch (error) {
      toast.error(presentCoreError(messages, locale, error, messages.shell.operationFailed));
    }
  };

  const hasPendingEdit = () => {
    if (!content.current?.querySelector("[data-unsaved-comment], [data-record-editing]"))
      return false;
    toast.info(messages.recordView.finishEditing);
    return true;
  };
  const move = async (go: () => Promise<void>) => {
    if (deleting || shareTrigger || !open || hasPendingEdit()) return;
    await go();
  };
  const finishAgentHandoff = () => {
    if (!hasPendingEdit()) setOpen(false);
  };
  const guardedNavigation = navigation && {
    ...navigation,
    canGoPrevious: !deleting && navigation.canGoPrevious,
    canGoNext: !deleting && navigation.canGoNext,
    goPrevious: () => move(navigation.goPrevious),
    goNext: () => move(navigation.goNext),
  };

  return (
    <AgentPanelHandoffContext.Provider value={finishAgentHandoff}>
      <Dialog
        onOpenChange={(next) => {
          if (!next) navigation?.cancel();
          setOpen(next);
        }}
        open={open}
      >
        <DialogContent
          ref={content}
          showCloseButton={false}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            content.current?.focus({ preventScroll: true });
          }}
          onKeyDown={(event) => {
            if (
              !guardedNavigation ||
              event.defaultPrevented ||
              !event.altKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.metaKey ||
              event.nativeEvent.isComposing
            )
              return;
            const target = event.target;
            // Keyboard events from nested portal menus also bubble through React.
            if (
              !(target instanceof HTMLElement) ||
              target.closest('[role="dialog"]') !== event.currentTarget ||
              target.closest(
                'input,textarea,select,[contenteditable=true],[role="textbox"],[role="menu"],[role="combobox"]',
              )
            )
              return;
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            if (event.repeat) return;
            if (event.key === "ArrowUp") void guardedNavigation.goPrevious();
            else void guardedNavigation.goNext();
          }}
          aria-describedby={undefined}
          className="flex h-[90dvh] w-[calc(100vw-2rem)] max-w-[1280px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1280px]"
          data-testid="record-detail-dialog"
          onCloseAutoFocus={(event) => {
            if (open || !mounted.current) {
              event.preventDefault();
              return;
            }
            if (returnFocusTo?.isConnected) {
              event.preventDefault();
              returnFocusTo.focus({ preventScroll: true });
            } else if (navigation) {
              event.preventDefault();
            }
            onClose();
          }}
        >
          <RecordDialogToolbar
            record={record}
            baseSlug={baseSlug}
            navigation={guardedNavigation}
            panelOpen={panelOpen}
            onTogglePanel={() => setPanelOpen((value) => !value)}
            onShare={setShareTrigger}
            onDelete={canDelete ? () => void deleteRecord() : undefined}
            deleteDisabled={deleting || !!navigation?.isNavigating || deletePending}
          />
          {shareTrigger && record ? (
            <RecordShareDialog
              record={record}
              returnFocusTo={shareTrigger}
              onClose={() => setShareTrigger(null)}
            />
          ) : null}
          {error ? (
            <div className="p-6 text-rejected-strong text-sm" role="alert">
              {error}
            </div>
          ) : !record && isLoading ? (
            <NodeDetailSkeleton variant="doc" />
          ) : (
            <div className="relative isolate min-h-0 flex-1" aria-busy={navigation?.isNavigating}>
              <div
                className={
                  navigation?.showSkeleton
                    ? "invisible h-full opacity-0"
                    : "h-full motion-safe:transition-opacity motion-safe:duration-150"
                }
              >
                <RecordDetailView
                  key={record?.id}
                  {...detailProps}
                  presentation="dialog"
                  dialogPanelOpen={panelOpen}
                  isNavigating={navigation?.isNavigating}
                />
              </div>
              {navigation?.showSkeleton && record && (
                <RecordNavigationSkeleton base={record.base} panelOpen={panelOpen} />
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </AgentPanelHandoffContext.Provider>
  );
}
