import { hasApiKeyLevel } from "busabase-contract/access-control/api-key-level";
import { Dialog } from "kui/dialog";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import { recordToolbarMessages } from "../../../i18n/record-toolbar";
import { AgentPanelHandoffContext } from "../agent-integration-context";
import type { BusabaseBreadcrumbItem } from "../helpers/view-types";
import { useRecordEditGuard } from "../hooks/use-record-edit-guard";
import type { RecordNavigationState } from "../hooks/use-record-navigation";
import { useIsAnonymousVisitor } from "../visitor-context";
import { DialogContent } from "./localized-dialog-content";
import { RecordToolbar } from "./record-dialog-toolbar";
import { RecordNavigationSkeleton } from "./record-navigation-skeleton";
import { RecordShareDialog } from "./record-share-dialog";
import { RecordDetailView, RecordEditorView } from "./record-views";
import { NodeDetailSkeleton } from "./skeletons";
import { useWorkspacePermissionLevel } from "./split-submit-button";

interface PageControls {
  editing: boolean;
  onEdit: () => void;
  onRead: () => void;
  onReturn?: () => void;
  returnLabel?: string;
  breadcrumbs: BusabaseBreadcrumbItem[];
  renderToolbar: (toolbar: ReactNode) => ReactNode;
}

interface RecordDetailSurfaceProps extends ComponentProps<typeof RecordDetailView> {
  page?: PageControls;
  onTogglePresentation?: () => void;
  onUploadAttachment?: ComponentProps<typeof RecordEditorView>["onUploadAttachment"];
  onSubmitUpdate: NonNullable<ComponentProps<typeof RecordEditorView>["onSubmitUpdate"]>;
  onClose?: () => void;
  onArchived: () => void;
  onDeleteSubmitted: (recordId: string, changeRequestId: string) => Promise<void>;
  deletePending: boolean;
  navigation?: RecordNavigationState;
  returnFocusTo?: HTMLElement | null;
  error?: string | null;
  isLoading?: boolean;
}

export function RecordDetailSurface({
  page,
  readingPosition,
  onTogglePresentation,
  onUploadAttachment,
  onSubmitUpdate,
  onClose,
  onArchived,
  onDeleteSubmitted,
  deletePending,
  navigation,
  returnFocusTo,
  error,
  isLoading = false,
  ...detailProps
}: RecordDetailSurfaceProps) {
  const { record, baseSlug, client, basePermissionLevel, onReverted } = detailProps;
  const [open, setOpen] = useState(true);
  const [editId, setEditId] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(() => readingPosition?.current?.panelOpen ?? true);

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
  const canEdit =
    !isAnon &&
    record?.status === "active" &&
    hasApiKeyLevel(
      basePermissionLevel ?? record.base.viewerPermissionLevel ?? workspacePermission,
      "changeRequest",
    );

  // A direct /edit visit can arrive before its Base grant. Once a draft exists,
  // losing the grant hides Submit without unmounting the user's inputs.
  const hasDraft = !!editId && editId === record?.id;
  const editing = page ? page.editing && (canEdit || hasDraft) : hasDraft;
  useLayoutEffect(() => {
    if (page?.editing !== undefined) setEditId(editing ? (record?.id ?? null) : null);
  }, [page?.editing, editing, record?.id]);
  const exitEdit = () => {
    setEditError(null);
    if (page) page.onRead();
    else setEditId(null);
  };
  const guard = useRecordEditGuard({ active: editing, onCancel: exitEdit });
  const cancelEdit = () => guard.requestExit(exitEdit);
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    if (!editing && wasEditing.current) {
      const edit = content.current?.querySelector<HTMLElement>('[data-testid="record-edit"]');
      const more = content.current?.querySelector<HTMLElement>('[data-testid="record-more"]');
      (edit?.offsetWidth ? edit : more)?.focus({ preventScroll: true });
    }
    wasEditing.current = editing;
  }, [editing]);
  const deleteRecord = async () => {
    if (!canEdit || deleteInFlight.current || navigation?.isNavigating || deletePending) return;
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

  const hasPendingEdit = (switching = false) => {
    if (!content.current?.querySelector("[data-unsaved-comment], [data-record-editing]"))
      return false;
    toast.info(
      switching ? messages.recordView.finishEditing : recordToolbarMessages[locale].finishEditing,
    );
    return true;
  };
  const move = async (go: () => Promise<void>) => {
    if (deleting || shareTrigger || !open || hasPendingEdit(true)) return;
    await go();
  };
  const finishAgentHandoff = () => {
    if (!hasPendingEdit()) setOpen(false);
  };
  const guardedNavigation =
    !editing && navigation
      ? {
          ...navigation,
          canGoPrevious: !deleting && navigation.canGoPrevious,
          canGoNext: !deleting && navigation.canGoNext,
          goPrevious: () => move(navigation.goPrevious),
          goNext: () => move(navigation.goNext),
        }
      : undefined;

  const canLeave = () => !deleting && !hasPendingEdit();
  const toolbar = (
    <RecordToolbar
      presentation={page ? "page" : "dialog"}
      editing={editing}
      record={error ? null : record}
      baseSlug={baseSlug}
      canEdit={canEdit}
      canLeave={canLeave}
      onEdit={() => {
        if (!canEdit || !canLeave()) return;
        if (page) page.onEdit();
        else setEditId(record.id);
      }}
      onReturn={
        editing
          ? cancelEdit
          : page?.onReturn &&
            (() => {
              if (canLeave()) page.onReturn?.();
            })
      }
      returnLabel={page?.returnLabel}
      breadcrumbs={page?.breadcrumbs}
      onTogglePresentation={
        onTogglePresentation &&
        (() => {
          if (canLeave()) onTogglePresentation();
        })
      }
      navigation={guardedNavigation}
      panelOpen={panelOpen}
      onTogglePanel={() => setPanelOpen((value) => !value)}
      onShare={setShareTrigger}
      onDelete={
        canEdit
          ? () => {
              if (canLeave()) void deleteRecord();
            }
          : undefined
      }
      deleteDisabled={deleting || !!navigation?.isNavigating || deletePending}
    />
  );
  const body = (
    <>
      {guard.confirmation}
      {shareTrigger && record && (
        <RecordShareDialog
          record={record}
          returnFocusTo={shareTrigger}
          onClose={() => setShareTrigger(null)}
        />
      )}
      {(error || editError) && (
        <div
          className="shrink-0 bg-rejected/10 px-6 py-2 text-rejected-strong text-sm"
          role="alert"
        >
          {error ?? editError}
        </div>
      )}
      {error && !editing ? null : !record && isLoading ? (
        <NodeDetailSkeleton variant="doc" />
      ) : editing && record ? (
        <RecordEditorView
          key={record.id}
          mode="edit"
          base={record.base}
          record={record}
          records={detailProps.records}
          client={client}
          permissionLevel={canEdit ? basePermissionLevel : "read"}
          onCancel={cancelEdit}
          onStateChange={guard.onStateChange}
          onUploadAttachment={onUploadAttachment}
          onSubmitError={setEditError}
          onSubmitUpdate={async (draft, fields, options) => {
            await onSubmitUpdate(draft, fields, options);
            if (currentId.current !== draft.id) return;
            guard.release();
            exitEdit();
          }}
        />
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
              panelOpen={panelOpen}
              readingPosition={readingPosition}
              isNavigating={navigation?.isNavigating}
            />
          </div>
          {navigation?.showSkeleton && record && (
            <RecordNavigationSkeleton base={record.base} panelOpen={panelOpen} />
          )}
        </div>
      )}
    </>
  );

  if (page) {
    return (
      <div ref={content} className="flex h-full min-h-0 min-w-0 flex-col">
        {page.renderToolbar(toolbar)}
        {body}
      </div>
    );
  }

  const close = () => {
    navigation?.cancel();
    setOpen(false);
  };
  return (
    <AgentPanelHandoffContext.Provider value={finishAgentHandoff}>
      <Dialog
        onOpenChange={(next) => {
          if (next) setOpen(true);
          else if (editing) guard.requestExit(close);
          else if (canLeave()) close();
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
          onEscapeKeyDown={(event) => {
            if (!editing || event.defaultPrevented) return;
            event.preventDefault();
            if (event.isComposing || event.repeat) return;
            if (event.target instanceof Element && event.target.closest("[data-field-escape]"))
              return;
            cancelEdit();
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
            onClose?.();
          }}
        >
          {toolbar}
          {body}
        </DialogContent>
      </Dialog>
    </AgentPanelHandoffContext.Provider>
  );
}
