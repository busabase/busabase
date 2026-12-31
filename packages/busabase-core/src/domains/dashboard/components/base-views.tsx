import { useQuery } from "@tanstack/react-query";
import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type {
  BaseFieldVO,
  BaseVO,
  FieldType,
  LookupRollup,
  RecordVO,
  ViewGroupByVO,
  ViewVO,
} from "busabase-contract/types";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "kui/dialog";
import { Skeleton } from "kui/skeleton";
import { Pencil, PencilRuler, Plus, RotateCcw, Star, Table2, Trash2 } from "lucide-react";
import { type iString, iStringIsEmpty, iStringParse, iStringTrim } from "openlib/i18n/i-string";
import { SPALink as Link } from "openlib/ui/dashboard";
import { SegmentedControl, SegmentedControlItem } from "openlib/ui/segmented-control";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearch } from "wouter";
import { fmt, useCoreI18n, useCoreLocale, useIString } from "../../../i18n";
import { localizeCoreErrorMessage, presentCoreError } from "../../../i18n/localize-error";
import { type DateFieldOptions, getDateFieldOptions } from "../../base/utils/date-value";
import { isDeletableFieldType } from "../../base/utils/field-capabilities";
import { canConvertFieldType } from "../../base/utils/field-conversion";
import { getPrimaryField } from "../../base/utils/primary-field";
import { FormsForBasePanel } from "../../form/components/forms-for-base-panel";
import { isDerivedFieldSlug } from "../helpers/change-request";
import { createDefaultFieldOptions } from "../helpers/field";
import { getFieldDependencies } from "../helpers/field-dependencies";
import { fieldTypeOptions } from "../helpers/field-type-options";
import { fieldDesignHref, fieldRecordsHref } from "../helpers/field-visibility-navigation";
import { formatFullTime } from "../helpers/format";
import {
  type FormulaFieldOptions,
  formulaDependentFields,
  formulaFieldDraftKey,
  readFormulaFieldDraft,
  writeFormulaFieldDraft,
} from "../helpers/formula-field";
import { mergeSearchIntoHref } from "../helpers/link-search";
import { sameLookupConfig } from "../helpers/lookup";
import { retryUnlessNotFound } from "../helpers/query-state";
import { RECORD_PAGE_SIZES } from "../helpers/record-pagination-url";
import {
  buildSelectChoices,
  type ChoiceDraft,
  diffSelectChoices,
  type SelectChoice,
} from "../helpers/select-choices";
import { SourceViewProvider } from "../helpers/source-view-context";
import { resolveViewGrouping } from "../helpers/view-grouping";
import type {
  BaseTableViewState,
  CreateBaseFieldPayload,
  RecordSubmitOptions,
  RecordsPagination,
  UpdateBaseFieldPatch,
  ViewFormPayload,
  ViewSubmitOptions,
  ViewUpdatePayload,
} from "../helpers/view-types";
import type { UpdateRecordCell } from "../hooks/use-base-grid-editing";
import type { FieldFileUploader } from "../hooks/use-field-file-upload";
import type { RecordFindControl } from "../hooks/use-record-find";
import { useRegisterTopbarNodeActions } from "../hooks/use-register-topbar-node-actions";
import { useRegisterTopbarNodeInfo } from "../hooks/use-register-topbar-node-info";
import { registerSidePanelTab, type SidePanelTabProps } from "../side-panel-registry";
import { useIsAnonymousVisitor } from "../visitor-context";
import type { KanbanMoveRecord } from "./base-kanban";
import { applyViewConfigToRecords, BusaBaseTable } from "./base-table";
import { DateFieldOptionsEditor } from "./date-field";
import { FieldContextLink } from "./field-context-link";
import { type ConversionPreview, FieldConversionPreview } from "./field-conversion-preview";
import { FieldHelpSettings, type FieldHelpValue, hasFieldHelp } from "./field-help";
import { IStringNameInput } from "./i-string-input";
import { DialogContent } from "./localized-dialog-content";
import { type LookupConfigDraft, LookupFieldConfig } from "./lookup-field-config";
import { NodeActionsMenu } from "./node-actions-menu";
import { NodeAgentPromptsButton } from "./node-agent-prompts-button";
import { NodeCommentsButton } from "./node-comments";
import { NodePinButton, nodeSidePanelTabId } from "./node-pin-button";
import { NodeSettingsDialog } from "./node-settings-dialog";
import { EmptyState, PropertyRow, SidebarPanel } from "./primitives";
import { RecordTitleBadge } from "./record-title-badge";
import { RecordsPaginationBar } from "./records-pagination-bar";
import { findReverseColumn, RelationReverseSettings } from "./relation-reverse-settings";
import { RichText } from "./rich-text";
import { SelectChoicesEditor } from "./select-choices-editor";
import { NodeDetailSkeleton } from "./skeletons";
import {
  SplitSubmitButton,
  SubmitPermissionProvider,
  useWorkspacePermissionLevel,
} from "./split-submit-button";

// The formula editor is CodeMirror (~100 KB gzipped). It opens only when someone edits a formula
// field, so it is not worth putting in the chunk every workspace page downloads.
const FormulaFieldEditor = lazy(async () => ({
  default: (await import("./formula-field-editor")).FormulaFieldEditor,
}));
const formulaEditorFallback = <Skeleton className="h-32 w-full" />;

const isChoiceField = (field: BaseFieldVO) =>
  field.type === "select" || field.type === "multiselect";

const fieldChoices = (field: BaseFieldVO): SelectChoice[] => field.options.choices ?? [];

const sameDateOptions = (left: DateFieldOptions, right: DateFieldOptions) =>
  Boolean(left.includeTime) === Boolean(right.includeTime) &&
  (left.timezone ?? "") === (right.timezone ?? "");

export function BaseDetailView({
  activeView,
  viewState,
  client,
  archivedViews = [],
  archivedRecords = [],
  archivedPagination,
  records,
  orderedRecords,
  orpc,
  pagination,
  recordFind,
  base,
  onCreateView,
  onDeleteView,
  onDeleteRecords,
  onImportRecords,
  onUpdateRecords,
  onRestoreView,
  onRestoreRecord,
  onMoveRecord,
  onOpenRecord,
  onPatchRecord,
  onReorderView,
  onUpdateRecordCell,
  onUploadAttachment,
  onUpdateView,
  views,
  onLocalGroupingChange,
}: {
  client: BusabaseDashboardApiClient;
  onLocalGroupingChange?: (groupBy: ViewGroupByVO[]) => void;
  activeView: ViewVO | null;
  viewState?: BaseTableViewState;
  archivedViews?: ViewVO[];
  archivedRecords?: RecordVO[];
  archivedPagination?: { hasMore: boolean; isLoadingMore: boolean; loadMore: () => void };
  records: RecordVO[];
  /**
   * When the active view's sort was pushed to the server, these are the rows in
   * the authoritative server order — use them directly (no client re-sort) so
   * paging shows correct order without loading the whole base.
   */
  orderedRecords?: RecordVO[];
  /** Wired through to the header's "•••" menu (NodeActionsMenu). */
  orpc: BusabaseQueryUtils;
  pagination?: RecordsPagination;
  recordFind?: RecordFindControl;
  base: BaseVO | null;
  onCreateView: (
    base: BaseVO,
    payload: ViewFormPayload,
    options?: ViewSubmitOptions,
  ) => Promise<void>;
  onDeleteView: (view: ViewVO) => Promise<void>;
  onDeleteRecords?: (
    records: RecordVO[],
    options?: RecordSubmitOptions,
  ) => Promise<{ ok: number; failed: number }>;
  /** Patch every selected record in one atomic change request. */
  onUpdateRecords?: (
    base: BaseVO,
    records: RecordVO[],
    fields: Record<string, unknown>,
    options?: RecordSubmitOptions,
  ) => Promise<void>;
  /** Create N records from pasted rows, as one change request. */
  onImportRecords?: (
    base: BaseVO,
    rows: Array<Record<string, unknown>>,
    options?: RecordSubmitOptions,
  ) => Promise<void>;
  onRestoreView?: (view: ViewVO) => Promise<void>;
  onRestoreRecord?: (record: RecordVO) => Promise<void>;
  onMoveRecord?: KanbanMoveRecord;
  onOpenRecord?: (record: RecordVO) => void;
  onPatchRecord?: (
    record: RecordVO,
    patch: Record<string, unknown>,
  ) => Promise<{ materialized: true } | { materialized: false; changeRequestId: string }>;
  /** Drag-to-reorder a view tab; `position` is its 0-based target index among the Base's views. */
  onReorderView?: (view: ViewVO, position: number) => void;
  /** In-cell editing of one field; see `BusaBaseTable`. */
  onUpdateRecordCell?: UpdateRecordCell;
  /** Uploads attachment field files before the table submits its cell patch. */
  onUploadAttachment?: FieldFileUploader;
  onUpdateView: (
    view: ViewVO,
    payload: ViewUpdatePayload,
    options?: ViewSubmitOptions,
  ) => Promise<void>;
  views: ViewVO[];
}) {
  const scrollElementRef = useRef<HTMLDivElement>(null);
  // What this viewer may do on THIS Base: the server's effective node level
  // (workspace baseline + node grants + credential ceiling — exactly what it
  // enforces). Falls back to the workspace level when the host's Base VO does
  // not carry it, so older hosts behave as before.
  const workspacePermissionLevel = useWorkspacePermissionLevel();
  const basePermissionLevel = base?.viewerPermissionLevel ?? workspacePermissionLevel;
  useLayoutEffect(() => {
    const element = scrollElementRef.current;
    if (!viewState || !element || pagination?.isLoading) return;
    const savedTop = viewState.scrollTop;
    let restoring = savedTop > 0;
    element.scrollTop = savedTop;
    // Native Back restores its own scroll state after React's layout effects.
    // Replay once after that step and ignore its transient zero scroll event.
    const frame = restoring
      ? requestAnimationFrame(() => {
          element.scrollTop = savedTop;
          restoring = false;
        })
      : null;
    const save = () => {
      if (!restoring) viewState.scrollTop = element.scrollTop;
    };
    element.addEventListener("scroll", save, { passive: true });
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      element.removeEventListener("scroll", save);
    };
  }, [viewState, pagination?.isLoading]);
  const baseViews = views.filter((view) => view.baseId === base?.id);
  const baseArchivedViews = archivedViews.filter((view) => view.baseId === base?.id);
  const baseArchivedRecords = archivedRecords.filter((record) => record.baseId === base?.id);
  // `orderedRecords` (server-sorted) is authoritative when present — skip the
  // client filter/sort so we don't reorder the server's paginated order.
  const filteredRecords = orderedRecords
    ? orderedRecords.filter((record) => record.baseId === base?.id)
    : applyViewConfigToRecords(
        records.filter((record) => record.baseId === base?.id),
        activeView?.config,
      );
  // Table and Gallery page through one flat record list, so the pager stays
  // docked below the scroll area. Kanban columns and the Calendar month load
  // their own slices, and Gantt draws the whole set: none of them has a page.
  // A grouped table pages each group on its own ("Load more" per group), so it
  // has no page numbers either.
  const isGroupedTable = Boolean(resolveViewGrouping(activeView, base?.fields ?? []));
  const showsPagination =
    (!activeView || activeView.type === "table" || activeView.type === "gallery") &&
    !isGroupedTable;
  return (
    <SourceViewProvider slug={activeView?.slug}>
      <section className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col">
        <div
          className="min-h-0 min-w-0 flex-1 overflow-auto"
          data-base-detail-scroll
          ref={scrollElementRef}
          // `overflow-anchor` only applies to the scroll box itself. A grouped
          // table restores its own position when rows arrive above the viewport
          // (see the anchoring effect in base-table.tsx); the browser's native
          // anchoring would move the same content a second time.
          style={isGroupedTable ? { overflowAnchor: "none" } : undefined}
        >
          <BaseTopbarSlots base={base} orpc={orpc} />
          <div className="px-6 py-5">
            <SubmitPermissionProvider permissionLevel={basePermissionLevel}>
              <BusaBaseTable
                activeView={activeView}
                onLocalGroupingChange={onLocalGroupingChange}
                viewState={viewState}
                client={client}
                archivedViews={baseArchivedViews}
                archivedRecords={baseArchivedRecords}
                archivedPagination={archivedPagination}
                base={base}
                onCreateView={onCreateView}
                onDeleteView={onDeleteView}
                onDeleteRecords={onDeleteRecords}
                onImportRecords={onImportRecords}
                onUpdateRecords={onUpdateRecords}
                onRestoreView={onRestoreView}
                onRestoreRecord={onRestoreRecord}
                onMoveRecord={onMoveRecord}
                onOpenRecord={onOpenRecord}
                onPatchRecord={onPatchRecord}
                onReorderView={onReorderView}
                onUpdateRecordCell={onUpdateRecordCell}
                onUploadAttachment={onUploadAttachment}
                onUpdateView={onUpdateView}
                records={filteredRecords}
                relationRecords={records}
                pagination={pagination}
                recordFind={recordFind}
                scrollElementRef={scrollElementRef}
                views={baseViews}
              />
            </SubmitPermissionProvider>
          </div>
        </div>
        {showsPagination && pagination ? (
          <RecordsPaginationBar
            className="mx-3 shrink-0 sm:mx-6 [&_ul]:flex-wrap [&_ul]:justify-end"
            pageSizeOptions={RECORD_PAGE_SIZES}
            {...pagination}
          />
        ) : null}
      </section>
    </SourceViewProvider>
  );
}

/**
 * The type selector plus the dry run behind it.
 *
 * The preview is not decoration — it is the feature. A convert drops every value
 * that cannot be re-expressed in the new type, and those values are NOT
 * recoverable from the change request. The panel itself lives in
 * `./field-conversion-preview` because the approver reading the change request
 * needs the exact same sentence (see `ConvertFieldImpact` in
 * `change-request-review.tsx`) — including its derived "will be cleared" count.
 */
function FieldTypeConversionPanel({
  choiceMode,
  field,
  onChoiceModeChange,
  onTargetTypeChange,
  preview,
  targetType,
}: {
  choiceMode: "auto_create" | "null_on_missing";
  field: BaseFieldVO;
  onChoiceModeChange: (mode: "auto_create" | "null_on_missing") => void;
  onTargetTypeChange: (type: FieldType | null) => void;
  preview: {
    data?: ConversionPreview;
    error: unknown;
    isPending: boolean;
  };
  targetType: FieldType | null;
}) {
  const messages = useCoreI18n();
  // Ask the same two predicates the server gate asks, never a third hardcoded
  // list: a stale duplicate of exactly this set is what once let `member → text`
  // through and nulled a whole column with no error and no undo.
  const convertibleTargets = fieldTypeOptions.filter(
    (type) => type !== field.type && canConvertFieldType(field.type, type),
  );
  const sourceUnconvertible = convertibleTargets.length === 0;
  const wantsChoiceMode = targetType === "select" || targetType === "multiselect";

  return (
    <div className="mt-4 border-border/50 border-t pt-4">
      {/** biome-ignore lint/a11y/noLabelWithoutControl: the select below is the control */}
      <label className="block font-medium text-muted-foreground text-xs">
        {messages.base.fieldTypeChange}
      </label>
      <select
        className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary disabled:opacity-50"
        disabled={sourceUnconvertible}
        onChange={(event) => {
          const next = event.target.value as FieldType;
          onTargetTypeChange(next === field.type ? null : next);
        }}
        value={targetType ?? field.type}
      >
        <option value={field.type}>{messages.fieldTypes[field.type]}</option>
        {convertibleTargets
          .filter((type) => type !== field.type)
          .map((type) => (
            <option key={type} value={type}>
              {messages.fieldTypes[type]}
            </option>
          ))}
      </select>
      {sourceUnconvertible ? (
        <p className="mt-1 text-muted-foreground text-xs">
          {messages.base.fieldTypeChangeUnavailable}
        </p>
      ) : null}

      {targetType && wantsChoiceMode ? (
        <fieldset className="mt-3">
          <legend className="font-medium text-muted-foreground text-xs">
            {messages.base.conversionChoiceModeLegend}
          </legend>
          {(["null_on_missing", "auto_create"] as const).map((mode) => (
            <label className="mt-1.5 flex items-start gap-2 text-sm" key={mode}>
              <input
                checked={choiceMode === mode}
                className="mt-0.5"
                name="select-choice-mode"
                onChange={() => onChoiceModeChange(mode)}
                type="radio"
                value={mode}
              />
              <span>
                {mode === "auto_create"
                  ? messages.base.conversionChoiceModeAutoCreate
                  : messages.base.conversionChoiceModeNullOnMissing}
                <span className="block text-muted-foreground text-xs">
                  {mode === "auto_create"
                    ? messages.base.conversionChoiceModeAutoCreateHint
                    : messages.base.conversionChoiceModeNullOnMissingHint}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}

      {targetType ? <FieldConversionPreview field={field} preview={preview} /> : null}
    </div>
  );
}

export function BaseSetupView({
  base,
  bases,
  originViewId,
  draftScope = "local",
  deletedFields = [],
  orpc,
  onConvertFieldType,
  onCreateField,
  onCreateReverseField,
  onDeleteField,
  onRestoreField,
  onSetPrimaryField,
  onUpdateField,
}: {
  base: BaseVO | null;
  /**
   * Every Base, for the relation picker and the cross-Base dependency check.
   * Other Bases may carry only their relation and lookup fields
   * (`bases.list({ fields: "links" })`); `base` itself is always complete.
   */
  bases: BaseVO[];
  originViewId?: string;
  draftScope?: string;
  deletedFields?: BaseFieldVO[];
  /** Wired through to the header's "•••" menu (NodeActionsMenu) AND the
   *  read-only "Base Info" card's "Edit" button (opens `NodeSettingsDialog`). */
  orpc: BusabaseQueryUtils;
  /**
   * Change a field's TYPE. Its own callback, never folded into
   * `onUpdateField`: the update endpoint rejects `type` outright, so a
   * bundled rename+retype would silently drop the retype and report success.
   * The conversion request may carry the edited display name atomically.
   */
  onConvertFieldType?: (
    base: BaseVO,
    fieldId: string,
    newType: FieldType,
    selectChoiceMode: "auto_create" | "null_on_missing",
    options?: { mergeImmediately?: boolean; name?: iString },
  ) => Promise<void>;
  onCreateField: (
    base: BaseVO,
    payload: CreateBaseFieldPayload,
    options?: { mergeImmediately?: boolean; reverse?: { name: string }; requestId?: string },
  ) => Promise<void>;
  /**
   * Show an existing relation field on its target Base too: create the reverse
   * column there (`options.reverseOfFieldId`). Absent → the edit dialog offers
   * no two-way switch.
   */
  onCreateReverseField?: (
    base: BaseVO,
    forwardFieldId: string,
    name: string,
    options?: { mergeImmediately?: boolean },
  ) => Promise<void>;
  /** Soft-delete a field. The undo is `onRestoreField`. */
  onDeleteField?: (
    base: BaseVO,
    fieldId: string,
    options?: { mergeImmediately?: boolean },
  ) => Promise<void>;
  onRestoreField?: (base: BaseVO, fieldId: string) => Promise<void>;
  onSetPrimaryField?: (
    base: BaseVO,
    fieldId: string,
    options?: { mergeImmediately?: boolean },
  ) => Promise<void>;
  /** Rename a field and, for select / multiselect, edit its choices — one change request. */
  onUpdateField?: (
    base: BaseVO,
    fieldId: string,
    patch: UpdateBaseFieldPatch,
    options?: { mergeImmediately?: boolean },
  ) => Promise<void>;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const resolveIString = useIString();
  const currentSearch = useSearch();
  // Base Info is now read-only here — editing (name/description/icon) opens
  // the unified `NodeSettingsDialog` General tab, same as every other node
  // type. Base used to keep its own inline rename form + `submitRenameBase`
  // (`dashboard/index.tsx`) because `NodeRenameDialog` explicitly never
  // handled Base nodes; that carve-out is gone now that one dialog covers
  // every node type.
  const [isBaseSettingsOpen, setIsBaseSettingsOpen] = useState(false);
  const [fieldName, setFieldName] = useState<iString>("");
  const [fieldHelp, setFieldHelp] = useState<FieldHelpValue>({});
  const [fieldSlug, setFieldSlug] = useState("");
  const [fieldType, setFieldType] = useState<FieldType>("text");
  const [targetBaseId, setTargetBaseId] = useState("");
  const [codeLanguage, setCodeLanguage] = useState("text");
  const [numberFormat, setNumberFormat] = useState<"plain" | "currency">("plain");
  const [currencyCode, setCurrencyCode] = useState("USD");
  const [dateOptions, setDateOptions] = useState<DateFieldOptions>({});
  const [formulaOptions, setFormulaOptions] = useState<FormulaFieldOptions>({ expression: "" });
  const [isFormulaValid, setIsFormulaValid] = useState(false);
  // `lookup` config: which relation field to hop through, which field on the
  // related Base to pull over, and how to roll the pulled values up.
  const [lookupRelationSlug, setLookupRelationSlug] = useState("");
  const [lookupTargetSlug, setLookupTargetSlug] = useState("");
  const [lookupRollup, setLookupRollup] = useState<LookupRollup>("values");
  const [lookupDraftBeforeRelation, setLookupDraftBeforeRelation] = useState<{
    name: iString;
    slug: string;
    required: boolean;
  } | null>(null);
  const [lookupAwaitingReview, setLookupAwaitingReview] = useState(false);
  const [isRequired, setIsRequired] = useState(false);
  const [isMultiple, setIsMultiple] = useState(true);
  // Two-way switch for a new relation field; `name: null` means "the default",
  // this Base's name, which is what Notion and Airtable call the other column.
  const [reverseDraft, setReverseDraft] = useState<{ enabled: boolean; name: string | null }>({
    enabled: true,
    name: null,
  });
  const [editingReverseDraft, setEditingReverseDraft] = useState<{
    enabled: boolean;
    name: string | null;
  }>({ enabled: false, name: null });
  // Choices typed into the add-field dialog for a select / multiselect field.
  const [choiceDrafts, setChoiceDrafts] = useState<ChoiceDraft[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const fieldCommandRef = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const [isAddFieldOpen, setIsAddFieldOpen] = useState(false);
  const addFieldNameInputRef = useRef<HTMLInputElement>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [formErrorDetail, setFormErrorDetail] = useState<{
    recordIds?: string[];
    removedChoiceIds?: string[];
    affectedRecordIds?: string[];
  } | null>(null);
  const [restoringFieldId, setRestoringFieldId] = useState<string | null>(null);
  const [editingFieldId, setEditingFieldId] = useState<string | null>(null);
  const [editingFieldName, setEditingFieldName] = useState<iString>("");
  const editingFieldNameInputRef = useRef<HTMLInputElement>(null);
  const [editingFieldHelp, setEditingFieldHelp] = useState<FieldHelpValue>({});
  // The edit dialog's working copy of a select field's choices.
  const [editingChoiceDrafts, setEditingChoiceDrafts] = useState<ChoiceDraft[]>([]);
  // The edit dialog's working copy of a date field's time settings.
  const [editingDateOptions, setEditingDateOptions] = useState<DateFieldOptions>({});
  const [editingLookup, setEditingLookup] = useState<LookupConfigDraft>({
    relationFieldSlug: "",
    targetFieldSlug: "",
    rollup: "values",
  });
  const [editingFormulaOptions, setEditingFormulaOptions] = useState<FormulaFieldOptions>({
    expression: "",
  });
  const [isEditingFormulaValid, setIsEditingFormulaValid] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);
  const [loadedDraftKey, setLoadedDraftKey] = useState<string | null>(null);
  const [isFieldRenameSaving, setIsFieldRenameSaving] = useState(false);
  const [fieldRenameError, setFieldRenameError] = useState<string | null>(null);
  const [recordTitleFieldId, setRecordTitleFieldId] = useState<string | null>(null);
  const [isRecordTitleSaving, setIsRecordTitleSaving] = useState(false);
  const [recordTitleError, setRecordTitleError] = useState<string | null>(null);
  // Type conversion lives in the SAME dialog as rename, but is submitted as its
  // own change request — see `onConvertFieldType`.
  const [editingFieldType, setEditingFieldType] = useState<FieldType | null>(null);
  const [selectChoiceMode, setSelectChoiceMode] = useState<"auto_create" | "null_on_missing">(
    "null_on_missing",
  );
  const [isFieldConvertSaving, setIsFieldConvertSaving] = useState(false);
  const [deletingFieldId, setDeletingFieldId] = useState<string | null>(null);
  const [isFieldDeleteSaving, setIsFieldDeleteSaving] = useState(false);
  const [fieldDeleteError, setFieldDeleteError] = useState<string | null>(null);

  const editingFieldForQuery = base?.fields.find((field) => field.id === editingFieldId) ?? null;
  const draftKey = base ? formulaFieldDraftKey(draftScope, base.id) : null;
  useEffect(() => {
    if (!draftKey || !base || loadedDraftKey === draftKey) return;
    setIsAddFieldOpen(false);
    setEditingFieldId(null);
    setFieldName("");
    setFieldSlug("");
    setFieldType("text");
    setFormulaOptions({ expression: "" });
    setDraftRestored(false);
    const draft = readFormulaFieldDraft(draftKey);
    if (draft?.operation === "add") {
      setFieldName(draft.name);
      setFieldSlug(draft.slug);
      setFieldType("formula");
      setFormulaOptions(draft.formula);
      setIsAddFieldOpen(true);
      setDraftRestored(true);
    } else if (draft?.operation === "edit") {
      const field = base.fields.find(
        (item) => item.id === draft.fieldId && item.type === "formula",
      );
      if (field && field.options.formula?.expression === draft.originalExpression) {
        setEditingFieldId(field.id);
        setEditingFieldName(draft.name);
        setEditingFieldHelp(field.options.help ?? {});
        setEditingFormulaOptions(draft.formula);
        setDraftRestored(true);
      } else writeFormulaFieldDraft(draftKey, null);
    }
    setLoadedDraftKey(draftKey);
  }, [draftKey, base, loadedDraftKey]);
  useEffect(() => {
    if (!draftKey || loadedDraftKey !== draftKey) return;
    if (isAddFieldOpen && fieldType === "formula") {
      writeFormulaFieldDraft(draftKey, {
        operation: "add",
        name: fieldName,
        slug: fieldSlug,
        formula: formulaOptions,
      });
    } else if (editingFieldForQuery?.type === "formula") {
      writeFormulaFieldDraft(draftKey, {
        operation: "edit",
        fieldId: editingFieldForQuery.id,
        originalExpression: editingFieldForQuery.options.formula?.expression,
        name: editingFieldName,
        slug: editingFieldForQuery.slug,
        formula: editingFormulaOptions,
      });
    }
  }, [
    draftKey,
    loadedDraftKey,
    isAddFieldOpen,
    fieldType,
    fieldName,
    fieldSlug,
    formulaOptions,
    editingFieldForQuery,
    editingFieldName,
    editingFormulaOptions,
  ]);
  const formulaSamplesQuery = useQuery({
    ...orpc.records.list.queryOptions({ input: { baseId: base?.id ?? "", limit: 5 } }),
    enabled: Boolean(
      base?.id &&
        ((isAddFieldOpen && fieldType === "formula") || editingFieldForQuery?.type === "formula"),
    ),
    retry: false,
  });
  const conversionTargetType =
    editingFieldType && editingFieldType !== editingFieldForQuery?.type ? editingFieldType : null;
  /**
   * The dry run. Runs only once a DIFFERENT type is picked, so merely renaming a
   * field never touches the wire. `selectChoiceMode` is part of the input on
   * purpose: it changes the answer (under `auto_create` a value with no matching
   * choice mints one; under `null_on_missing` the same value is dropped), so
   * flipping the radio must refetch rather than reuse a stale preview.
   */
  const conversionPreviewQuery = useQuery({
    ...orpc.bases.previewFieldConversion.queryOptions({
      input: {
        baseId: base?.id ?? "",
        fieldId: editingFieldId ?? "",
        newType: conversionTargetType ?? "text",
        selectChoiceMode,
      },
    }),
    enabled: Boolean(base?.id && editingFieldId && conversionTargetType),
    retry: false,
  });

  const pendingDeleteField = base?.fields.find((field) => field.id === deletingFieldId) ?? null;
  /**
   * How many records actually carry a value in the column about to be deleted.
   * `records.count` is exact on every path, and `fieldType` is the same pushdown
   * hint the dashboard already sends for view filters. Fetched only while the
   * confirmation is open.
   */
  const deleteImpactQuery = useQuery({
    ...orpc.records.count.queryOptions({
      input: {
        baseId: base?.id ?? "",
        ...(pendingDeleteField
          ? {
              filters: [
                {
                  fieldSlug: pendingDeleteField.slug,
                  fieldType: pendingDeleteField.type,
                  operator: "not_empty" as const,
                },
              ],
            }
          : {}),
      },
    }),
    enabled: Boolean(
      base?.id &&
        pendingDeleteField &&
        pendingDeleteField.type !== "lookup" &&
        pendingDeleteField.type !== "formula",
    ),
    retry: false,
  });
  const deleteViewsQuery = useQuery({
    ...orpc.bases.listViews.queryOptions({ input: { baseId: base?.id ?? "" } }),
    enabled: Boolean(base?.id && pendingDeleteField),
    retry: false,
  });
  const fieldDependencies = useMemo(
    () =>
      pendingDeleteField
        ? getFieldDependencies(
            pendingDeleteField,
            base ? [base, ...bases.filter((candidate) => candidate.id !== base.id)] : bases,
            deleteViewsQuery.data ?? [],
          )
        : [],
    [pendingDeleteField, base, bases, deleteViewsQuery.data],
  );
  const hasLookupFormulaDependents =
    pendingDeleteField?.type === "lookup" &&
    fieldDependencies.some((dependency) => dependency.kind === "formula");
  const hasFormulaDependents =
    pendingDeleteField?.type === "formula" &&
    fieldDependencies.some(
      (dependency) => dependency.kind === "formula" || dependency.kind === "lookup",
    );
  const hasBlockingFieldDependents = hasLookupFormulaDependents || hasFormulaDependents;

  if (!base) {
    return (
      <div className="flex-1 p-4">
        <section>
          <EmptyState
            title={messages.base.baseNotFoundTitle}
            body={messages.base.baseNotFoundBody}
          />
        </section>
      </div>
    );
  }

  const choiceErrorMessage = (result: { error: "blank" | "duplicate"; name?: string }) =>
    result.error === "blank"
      ? messages.base.choiceNameRequired
      : fmt(messages.base.choiceNameDuplicate, { name: result.name ?? "" });

  const resetAddFieldForm = () => {
    setFieldName("");
    setFieldHelp({});
    setFieldSlug("");
    setFieldType("text");
    setTargetBaseId("");
    setCodeLanguage("text");
    setNumberFormat("plain");
    setCurrencyCode("USD");
    setDateOptions({});
    setFormulaOptions({ expression: "" });
    setIsFormulaValid(false);
    setDraftRestored(false);
    setLookupRelationSlug("");
    setLookupTargetSlug("");
    setLookupRollup("values");
    setLookupDraftBeforeRelation(null);
    setLookupAwaitingReview(false);
    setIsRequired(false);
    setIsMultiple(true);
    setReverseDraft({ enabled: true, name: null });
    fieldCommandRef.current = null;
    setChoiceDrafts([]);
    setFormError(null);
    setFormErrorDetail(null);
  };

  const closeAddFieldDialog = () => {
    if (isSaving) return;
    if (
      fieldType === "formula" &&
      (formulaOptions.expression || fieldName || fieldSlug) &&
      !window.confirm(messages.formula.discardChanges)
    )
      return;
    if (draftKey && fieldType === "formula") writeFormulaFieldDraft(draftKey, null);
    setIsAddFieldOpen(false);
    resetAddFieldForm();
  };

  const submit = async (options?: { mergeImmediately?: boolean }) => {
    const name = iStringTrim(fieldName);
    const slug = fieldSlug.trim();
    if (iStringIsEmpty(name) || !slug) {
      setFormError(messages.base.fieldNameSlugRequired);
      return;
    }
    if (fieldType === "relation" && !targetBaseId) {
      setFormError(messages.base.relationTargetRequired);
      return;
    }
    if (fieldType === "lookup" && (!lookupRelationSlug || !lookupTargetSlug)) {
      setFormError(messages.base.lookupConfigRequired);
      return;
    }
    if (fieldType === "formula" && !isFormulaValid) return;
    const isSelectType = fieldType === "select" || fieldType === "multiselect";
    const builtChoices = isSelectType ? buildSelectChoices(choiceDrafts) : null;
    if (builtChoices && !builtChoices.ok) {
      setFormError(choiceErrorMessage(builtChoices));
      return;
    }

    setIsSaving(true);
    setFormError(null);
    setFormErrorDetail(null);
    try {
      const createField = (
        payload: CreateBaseFieldPayload,
        createOptions?: { mergeImmediately?: boolean; reverse?: { name: string } },
      ) => {
        if (payload.type !== "relation") return onCreateField(base, payload, createOptions);
        // Retry a failed command with the same key, but never reuse a key for
        // another field definition or a new dialog operation.
        const fingerprint = JSON.stringify([base.id, payload, createOptions]);
        if (fieldCommandRef.current?.fingerprint !== fingerprint) {
          fieldCommandRef.current = { fingerprint, requestId: crypto.randomUUID() };
        }
        return onCreateField(base, payload, {
          ...createOptions,
          requestId: fieldCommandRef.current.requestId,
        });
      };
      await createField(
        {
          name,
          ...(originViewId ? { originViewId } : {}),
          options: {
            ...(hasFieldHelp(fieldHelp) ? { help: fieldHelp } : {}),
            ...(fieldType === "formula"
              ? { formula: formulaOptions }
              : fieldType === "code"
                ? { code: { language: codeLanguage || "text" } }
                : fieldType === "lookup"
                  ? {
                      lookup: {
                        relationFieldSlug: lookupRelationSlug,
                        targetFieldSlug: lookupTargetSlug,
                        rollup: lookupRollup,
                      },
                    }
                  : fieldType === "number" && numberFormat === "currency"
                    ? { number: { format: "currency", currency: currencyCode.trim() || "USD" } }
                    : fieldType === "date" && dateOptions.includeTime
                      ? { date: dateOptions }
                      : builtChoices?.ok
                        ? { choices: builtChoices.choices }
                        : createDefaultFieldOptions(fieldType, targetBaseId, isMultiple)),
          },
          required: fieldType === "formula" ? false : isRequired,
          slug,
          type: fieldType,
        },
        fieldType === "relation" && reverseDraft.enabled && targetBaseId !== base.id
          ? { ...options, reverse: { name: reverseDraft.name?.trim() || base.name } }
          : options,
      );
      if (draftKey) writeFormulaFieldDraft(draftKey, null);
      resetAddFieldForm();
      if (fieldType === "relation" && lookupDraftBeforeRelation) {
        setFieldName(lookupDraftBeforeRelation.name);
        setFieldSlug(lookupDraftBeforeRelation.slug);
        setIsRequired(lookupDraftBeforeRelation.required);
        setFieldType("lookup");
        setLookupRelationSlug(options?.mergeImmediately ? slug : "");
        setLookupAwaitingReview(!options?.mergeImmediately);
      } else {
        setIsAddFieldOpen(false);
      }
    } catch (error) {
      const msg = presentCoreError(messages, locale, error, messages.base.failedAddField);
      setFormError(msg);
      // Surface structured error detail if the server returned record/choice ids.
      if (error && typeof error === "object" && "data" in error) {
        const data = (error as { data?: unknown }).data;
        if (data && typeof data === "object") {
          setFormErrorDetail(data as typeof formErrorDetail);
        }
      }
    } finally {
      setIsSaving(false);
    }
  };

  const resetFieldRenameForm = () => {
    setEditingFieldId(null);
    setEditingFieldName("");
    setEditingFieldHelp({});
    setEditingChoiceDrafts([]);
    setEditingDateOptions({});
    setEditingLookup({ relationFieldSlug: "", targetFieldSlug: "", rollup: "values" });
    setEditingFormulaOptions({ expression: "" });
    setIsEditingFormulaValid(false);
    setDraftRestored(false);
    setEditingFieldType(null);
    setSelectChoiceMode("null_on_missing");
    setEditingReverseDraft({ enabled: false, name: null });
    setFieldRenameError(null);
  };

  const closeFieldRenameDialog = () => {
    if (isFieldRenameSaving || isFieldConvertSaving) return;
    if (
      editingFieldForQuery?.type === "formula" &&
      (JSON.stringify(editingFormulaOptions) !==
        JSON.stringify(editingFieldForQuery.options.formula) ||
        JSON.stringify(editingFieldName) !== JSON.stringify(editingFieldForQuery.name)) &&
      !window.confirm(messages.formula.discardChanges)
    )
      return;
    if (draftKey && editingFieldForQuery?.type === "formula")
      writeFormulaFieldDraft(draftKey, null);
    resetFieldRenameForm();
  };

  const submitFieldConvert = async (fieldId: string, options?: { mergeImmediately?: boolean }) => {
    if (!base || !onConvertFieldType || !conversionTargetType) return;
    setIsFieldConvertSaving(true);
    setFieldRenameError(null);
    try {
      const name = iStringTrim(editingFieldName);
      if (iStringIsEmpty(name)) throw new Error(messages.base.fieldNameRequired);
      await onConvertFieldType(base, fieldId, conversionTargetType, selectChoiceMode, {
        ...options,
        ...(JSON.stringify(name) !== JSON.stringify(iStringTrim(editingFieldForQuery?.name ?? ""))
          ? { name }
          : {}),
      });
      resetFieldRenameForm();
    } catch (error) {
      setFieldRenameError(
        error instanceof Error
          ? localizeCoreErrorMessage(messages, error.message)
          : messages.base.failedConvertField,
      );
    } finally {
      setIsFieldConvertSaving(false);
    }
  };

  const submitFieldDelete = async (fieldId: string, options?: { mergeImmediately?: boolean }) => {
    if (!base || !onDeleteField || hasBlockingFieldDependents) return;
    setIsFieldDeleteSaving(true);
    setFieldDeleteError(null);
    try {
      await onDeleteField(base, fieldId, options);
      setDeletingFieldId(null);
    } catch (error) {
      const reason =
        error && typeof error === "object" && "data" in error
          ? (error.data as { reason?: unknown } | undefined)?.reason
          : undefined;
      setFieldDeleteError(
        reason === "lookup_has_formula_dependents"
          ? messages.base.deleteLookupFieldBlocked
          : reason === "formula_has_dependents" || reason === "formula_has_lookup_dependents"
            ? messages.base.deleteFormulaFieldBlocked
            : error instanceof Error
              ? localizeCoreErrorMessage(messages, error.message)
              : messages.base.failedDeleteField,
      );
    } finally {
      setIsFieldDeleteSaving(false);
    }
  };

  const submitFieldEdit = async (fieldId: string, options?: { mergeImmediately?: boolean }) => {
    if (!base || !onUpdateField) return;
    const field = base.fields.find((item) => item.id === fieldId);
    const name = iStringTrim(editingFieldName);
    if (iStringIsEmpty(name)) {
      setFieldRenameError(messages.base.fieldNameRequired);
      return;
    }
    const patch: UpdateBaseFieldPatch = {};
    if (JSON.stringify(name) !== JSON.stringify(iStringTrim(field?.name ?? ""))) patch.name = name;
    if (JSON.stringify(field?.options.help ?? {}) !== JSON.stringify(editingFieldHelp)) {
      patch.help = hasFieldHelp(editingFieldHelp) ? editingFieldHelp : null;
    }
    if (field?.type === "lookup") {
      if (!editingLookup.relationFieldSlug || !editingLookup.targetFieldSlug) {
        setFieldRenameError(messages.base.lookupConfigRequired);
        return;
      }
      if (!sameLookupConfig(field.options.lookup, editingLookup)) {
        patch.lookup = editingLookup;
      }
    }
    const previousChoices = field ? fieldChoices(field) : [];
    if (field && isChoiceField(field)) {
      const built = buildSelectChoices(
        editingChoiceDrafts,
        new Set(previousChoices.map((choice) => choice.id)),
      );
      if (!built.ok) {
        setFieldRenameError(choiceErrorMessage(built));
        return;
      }
      // Only send choices when they actually changed, so a plain rename stays
      // a plain rename (and never trips the in-use guard on the server).
      if (diffSelectChoices(previousChoices, built.choices).changed) {
        patch.choices = built.choices;
      }
    }
    // Same for a date field's time settings: only send them when they changed.
    if (
      field?.type === "date" &&
      !sameDateOptions(getDateFieldOptions(field.options), editingDateOptions)
    ) {
      patch.date = editingDateOptions;
    }
    if (field?.type === "formula") {
      if (!isEditingFormulaValid) return;
      if (JSON.stringify(field.options.formula) !== JSON.stringify(editingFormulaOptions)) {
        patch.formula = editingFormulaOptions;
        const impacted = formulaDependentFields(base.fields, field.slug);
        if (
          field.options.formula?.expression !== editingFormulaOptions.expression &&
          impacted.length &&
          !window.confirm(
            fmt(messages.formula.confirmDependencies, {
              fields: impacted.map((item) => resolveIString(item.name)).join(", "),
            }),
          )
        )
          return;
      }
    }
    const targetBase = bases.find((item) => item.id === field?.options.targetBaseId);
    const createReverse =
      field?.type === "relation" &&
      editingReverseDraft.enabled &&
      Boolean(onCreateReverseField) &&
      targetBase &&
      targetBase.id !== base.id &&
      !findReverseColumn(field, targetBase);
    setIsFieldRenameSaving(true);
    setFieldRenameError(null);
    try {
      if (Object.keys(patch).length > 0 || !createReverse) {
        await onUpdateField(base, fieldId, patch, options);
      }
      if (createReverse) {
        await onCreateReverseField?.(
          base,
          fieldId,
          editingReverseDraft.name?.trim() || base.name,
          options,
        );
      }
      if (draftKey && field?.type === "formula") writeFormulaFieldDraft(draftKey, null);
      resetFieldRenameForm();
    } catch (error) {
      setFieldRenameError(
        choicesInUseMessage(error, previousChoices) ??
          presentCoreError(
            messages,
            locale,
            error,
            patch.choices || patch.date || patch.lookup || patch.formula
              ? messages.base.failedUpdateField
              : messages.base.failedRenameField,
          ),
      );
    } finally {
      setIsFieldRenameSaving(false);
    }
  };

  /**
   * The server refuses to drop a choice that active records still use, and says
   * which ones in `error.data`. Turn that into a sentence naming the choices
   * (the raw message only has ids and the field slug).
   */
  const choicesInUseMessage = (error: unknown, previousChoices: SelectChoice[]) => {
    const data =
      error && typeof error === "object" && "data" in error
        ? (error as { data?: { removedChoiceIds?: unknown; affectedRecordIds?: unknown } }).data
        : undefined;
    if (!Array.isArray(data?.removedChoiceIds) || !Array.isArray(data?.affectedRecordIds)) {
      return null;
    }
    const removedIds = new Set(data.removedChoiceIds as string[]);
    const names = previousChoices
      .filter((choice) => removedIds.has(choice.id))
      .map((choice) => `“${choice.name}”`);
    const count = data.affectedRecordIds.length;
    return fmt(messages.base.choicesStillInUse, {
      names: names.length > 0 ? names.join(", ") : [...removedIds].join(", "),
      count,
      plural: count === 1 ? "" : "s",
    });
  };

  const handleRestoreField = async (fieldId: string) => {
    if (!base || !onRestoreField) return;
    setRestoringFieldId(fieldId);
    try {
      await onRestoreField(base, fieldId);
    } finally {
      setRestoringFieldId(null);
    }
  };

  const submitRecordTitle = async (fieldId: string, options?: { mergeImmediately?: boolean }) => {
    if (!onSetPrimaryField) return;
    setIsRecordTitleSaving(true);
    setRecordTitleError(null);
    try {
      await onSetPrimaryField(base, fieldId, options);
      setRecordTitleFieldId(null);
    } catch (error) {
      setRecordTitleError(
        presentCoreError(messages, locale, error, messages.shell.operationFailed),
      );
    } finally {
      setIsRecordTitleSaving(false);
    }
  };

  const editingField = base.fields.find((field) => field.id === editingFieldId) ?? null;
  // A type conversion takes over the dialog; choices are edited only while the
  // field keeps its select / multiselect type.
  const isEditingChoices = Boolean(
    editingField && isChoiceField(editingField) && !conversionTargetType,
  );
  const editingPreviousChoices = editingField ? fieldChoices(editingField) : [];
  const editingDraftIds = new Set(editingChoiceDrafts.map((draft) => draft.id));
  const editingRemovedChoiceNames = isEditingChoices
    ? editingPreviousChoices
        .filter((choice) => !editingDraftIds.has(choice.id))
        .map((choice) => choice.name)
    : [];
  const editingBuiltChoices = isEditingChoices
    ? buildSelectChoices(
        editingChoiceDrafts,
        new Set(editingPreviousChoices.map((choice) => choice.id)),
      )
    : null;
  // A draft that can't be built yet (blank / duplicate) still counts as an edit:
  // the button should read "save", and pressing it explains what is wrong.
  const editingChoicesChanged = editingBuiltChoices
    ? !editingBuiltChoices.ok ||
      diffSelectChoices(editingPreviousChoices, editingBuiltChoices.choices).changed
    : false;
  // Time settings are edited only while the field stays a `date` field.
  const isEditingDateOptions = Boolean(editingField?.type === "date" && !conversionTargetType);
  const editingDateOptionsChanged =
    isEditingDateOptions && editingField
      ? !sameDateOptions(getDateFieldOptions(editingField.options), editingDateOptions)
      : false;
  const isEditingLookup = editingField?.type === "lookup" && !conversionTargetType;
  const editingLookupChanged =
    isEditingLookup &&
    editingField &&
    !sameLookupConfig(editingField.options.lookup, editingLookup);
  const isEditingFormula = editingField?.type === "formula" && !conversionTargetType;
  const editingFormulaChanged =
    isEditingFormula &&
    JSON.stringify(editingField.options.formula) !== JSON.stringify(editingFormulaOptions);
  const editingOptionsChanged =
    editingReverseDraft.enabled ||
    editingChoicesChanged ||
    editingDateOptionsChanged ||
    editingLookupChanged ||
    editingFormulaChanged ||
    JSON.stringify(editingField?.options.help ?? {}) !== JSON.stringify(editingFieldHelp);
  const primaryField = getPrimaryField(base);
  const recordTitleField = base.fields.find((field) => field.id === recordTitleFieldId) ?? null;

  return (
    <div
      className="h-full min-h-0 w-full min-w-0 flex-1 overflow-auto"
      data-dashboard-scroll="base-design"
    >
      <section>
        <BaseTopbarSlots base={base} orpc={orpc} />
        <div className="grid gap-6 px-6 py-4 xl:grid-cols-[minmax(0,1fr)_280px]">
          <div className="min-w-0 space-y-6">
            <div>
              <div className="flex items-center justify-between gap-3">
                <div className="font-semibold text-sm">{messages.base.baseInfo}</div>
                <button
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border/70 bg-card px-2.5 font-medium text-xs transition-colors hover:bg-accent"
                  onClick={() => setIsBaseSettingsOpen(true)}
                  type="button"
                >
                  <Pencil aria-hidden="true" className="size-3" />
                  {messages.common.edit}
                </button>
              </div>
              <div className="mt-3 grid gap-3">
                <div>
                  <span className="text-muted-foreground text-xs">{messages.common.name}</span>
                  <div className="mt-1 text-sm">{base.name}</div>
                </div>
                <div>
                  <span className="text-muted-foreground text-xs">
                    {messages.common.description}
                  </span>
                  <RichText className="mt-1 text-muted-foreground text-sm">
                    {base.description || messages.common.none}
                  </RichText>
                </div>
              </div>
              {isBaseSettingsOpen && (
                <NodeSettingsDialog
                  initialTab="general"
                  nodeId={base.nodeId}
                  nodeName={base.name}
                  nodeSlug={base.slug}
                  nodeType="base"
                  onOpenChange={setIsBaseSettingsOpen}
                  open={isBaseSettingsOpen}
                  orpc={orpc}
                />
              )}
            </div>

            <div data-base-fields>
              <div className="mb-2 flex flex-wrap items-end justify-between gap-3">
                <div className="font-semibold text-sm">{messages.common.fields}</div>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <span className="rounded-md bg-muted/55 px-2.5 py-1 text-muted-foreground text-xs">
                    {fmt(messages.base.fieldsCount, { count: base.fields.length })}
                  </span>
                  <button
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border/70 bg-card px-2.5 font-medium text-xs transition-colors hover:bg-accent"
                    onClick={() => {
                      resetAddFieldForm();
                      setIsAddFieldOpen(true);
                    }}
                    type="button"
                  >
                    <Plus aria-hidden="true" className="size-3.5" />
                    {messages.base.addField}
                  </button>
                </div>
              </div>
              <div className="hidden grid-cols-[minmax(0,1fr)_120px_84px_64px] gap-3 border-border/50 border-b px-2 py-2 text-muted-foreground text-xs sm:grid">
                <div>{messages.common.name}</div>
                <div>{messages.base.type}</div>
                <div>{messages.base.required}</div>
                <div>{messages.base.order}</div>
              </div>
              {base.fields.map((field) => (
                <div className="border-border/40 border-b" key={field.id}>
                  <div className="group grid min-h-12 grid-cols-1 items-center gap-3 rounded-md px-2 py-2 text-sm transition-colors hover:bg-muted/35 sm:grid-cols-[minmax(0,1fr)_120px_84px_64px]">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center gap-2">
                          <div className="truncate font-medium">{resolveIString(field.name)}</div>
                          {field.id === primaryField?.id ? (
                            <RecordTitleBadge
                              testId={`record-title-${field.id}`}
                              tooltip={messages.base.recordTitleBaseTooltip}
                            />
                          ) : null}
                        </div>
                        {isDerivedFieldSlug(resolveIString(field.name), field.slug) ? null : (
                          <div className="mt-0.5 truncate font-mono text-muted-foreground text-xs">
                            {field.slug}
                          </div>
                        )}
                        <div className="mt-1 text-muted-foreground text-xs sm:hidden">
                          {messages.fieldTypes[field.type]} ·{" "}
                          {field.required ? messages.base.required : "-"} · {messages.base.order}{" "}
                          {field.position}
                        </div>
                      </div>
                      {onUpdateField ? (
                        <button
                          aria-label={fmt(messages.base.renameFieldAria, {
                            name: resolveIString(field.name),
                          })}
                          className="shrink-0 rounded p-1 text-muted-foreground opacity-100 transition-opacity hover:text-foreground sm:opacity-0 sm:focus:opacity-100 sm:group-hover:opacity-100"
                          onClick={() => {
                            setEditingFieldId(field.id);
                            setEditingFieldName(field.name);
                            setEditingFieldHelp(field.options.help ?? {});
                            setEditingChoiceDrafts(
                              fieldChoices(field).map((choice) => ({ ...choice })),
                            );
                            setEditingDateOptions(getDateFieldOptions(field.options));
                            setEditingLookup({
                              relationFieldSlug: field.options.lookup?.relationFieldSlug ?? "",
                              targetFieldSlug: field.options.lookup?.targetFieldSlug ?? "",
                              rollup: field.options.lookup?.rollup ?? "values",
                              limit: field.options.lookup?.limit,
                            });
                            setEditingFormulaOptions(field.options.formula ?? { expression: "" });
                            setIsEditingFormulaValid(false);
                            setFieldRenameError(null);
                          }}
                          title={messages.base.renameField}
                          type="button"
                        >
                          <Pencil size={12} />
                        </button>
                      ) : null}
                      {onSetPrimaryField && field.id !== primaryField?.id ? (
                        <button
                          aria-label={fmt(messages.base.setAsRecordTitle, {
                            field: resolveIString(field.name),
                          })}
                          className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-primary/5 hover:text-primary"
                          data-testid={`set-record-title-${field.id}`}
                          onClick={() => {
                            setRecordTitleFieldId(field.id);
                            setRecordTitleError(null);
                          }}
                          title={messages.base.setAsRecordTitle}
                          type="button"
                        >
                          <Star size={13} />
                        </button>
                      ) : null}
                      {/* The record-title field and protected system fields are refused
                          server-side, so the affordance is absent rather than
                          offered-then-rejected. */}
                      {onDeleteField &&
                      field.id !== primaryField?.id &&
                      isDeletableFieldType(field.type) ? (
                        <button
                          aria-label={fmt(messages.base.deleteFieldAria, {
                            name: resolveIString(field.name),
                          })}
                          className="shrink-0 rounded p-1 text-muted-foreground opacity-100 transition-opacity hover:bg-rejected-strong/10 hover:text-rejected-strong sm:opacity-0 sm:focus:opacity-100 sm:group-hover:opacity-100"
                          data-testid={`delete-field-${field.id}`}
                          onClick={() => {
                            setDeletingFieldId(field.id);
                            setFieldDeleteError(null);
                          }}
                          title={messages.base.deleteField}
                          type="button"
                        >
                          <Trash2 size={13} />
                        </button>
                      ) : null}
                    </div>
                    <div className="hidden sm:block">
                      <span className="inline-flex max-w-full truncate rounded-md bg-muted/65 px-2 py-0.5 text-muted-foreground text-xs">
                        {messages.fieldTypes[field.type]}
                      </span>
                    </div>
                    <div className="hidden text-muted-foreground text-xs sm:block">
                      {field.required ? messages.base.required : "-"}
                    </div>
                    <div className="hidden font-mono text-muted-foreground text-xs sm:block">
                      {field.position}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <Dialog
              onOpenChange={(open) => {
                if (!open && !isRecordTitleSaving) {
                  setRecordTitleFieldId(null);
                  setRecordTitleError(null);
                }
              }}
              open={Boolean(recordTitleField)}
            >
              <DialogContent
                className="w-[calc(100%-2rem)] max-w-lg p-0"
                onEscapeKeyDown={(event) => {
                  if (isRecordTitleSaving) event.preventDefault();
                }}
                onPointerDownOutside={(event) => {
                  if (isRecordTitleSaving) event.preventDefault();
                }}
                showCloseButton={!isRecordTitleSaving}
              >
                <DialogHeader className="border-border/60 border-b px-5 py-4 pr-12 text-left">
                  <DialogTitle>{messages.base.setRecordTitleTitle}</DialogTitle>
                  <DialogDescription>
                    {fmt(messages.base.setRecordTitleDescription, {
                      field: recordTitleField ? resolveIString(recordTitleField.name) : "",
                    })}
                  </DialogDescription>
                </DialogHeader>
                <div className="px-5 py-4">
                  {recordTitleError ? (
                    <div className="mb-3 text-destructive text-sm">{recordTitleError}</div>
                  ) : null}
                  <div className="flex flex-wrap items-center justify-end gap-3">
                    <button
                      className="rounded-md border border-border/70 bg-card px-3 py-1.5 font-medium text-xs transition-colors hover:bg-accent disabled:opacity-50"
                      disabled={isRecordTitleSaving}
                      onClick={() => setRecordTitleFieldId(null)}
                      type="button"
                    >
                      {messages.common.cancel}
                    </button>
                    <SplitSubmitButton
                      changeRequestAction={{
                        label: messages.base.requestSetRecordTitle,
                        loadingLabel: messages.common.submitting,
                        onSubmit: () => recordTitleField && submitRecordTitle(recordTitleField.id),
                        isLoading: isRecordTitleSaving,
                      }}
                      disabled={isRecordTitleSaving}
                      hint={messages.common.mergeImmediatelyHint}
                      immediateAction={{
                        label: messages.base.setRecordTitleNow,
                        loadingLabel: messages.base.settingRecordTitle,
                        onSubmit: () =>
                          recordTitleField &&
                          submitRecordTitle(recordTitleField.id, { mergeImmediately: true }),
                        isLoading: isRecordTitleSaving,
                      }}
                    />
                  </div>
                </div>
              </DialogContent>
            </Dialog>

            <Dialog
              onOpenChange={(open) => {
                if (!open) closeFieldRenameDialog();
              }}
              open={Boolean(editingField)}
            >
              <DialogContent
                className={`max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] ${isEditingFormula ? "max-w-3xl" : "max-w-lg"} grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0`}
                onEscapeKeyDown={(event) => {
                  if (isFieldRenameSaving || isFieldConvertSaving) event.preventDefault();
                }}
                // Radix would focus the translations toggle rendered before the name field.
                onOpenAutoFocus={(event) => {
                  event.preventDefault();
                  editingFieldNameInputRef.current?.focus();
                  editingFieldNameInputRef.current?.select();
                }}
                onPointerDownOutside={(event) => {
                  if (isFieldRenameSaving || isFieldConvertSaving) event.preventDefault();
                }}
                showCloseButton={!isFieldRenameSaving && !isFieldConvertSaving}
              >
                <DialogHeader className="border-border/60 border-b px-5 py-4 pr-12 text-left">
                  <DialogTitle>
                    {onConvertFieldType ? messages.base.editFieldTitle : messages.base.renameField}:{" "}
                    {editingField ? resolveIString(editingField.name) : ""}
                  </DialogTitle>
                  <DialogDescription className="sr-only">
                    {messages.common.requestReviewHint}
                  </DialogDescription>
                </DialogHeader>
                <div className="min-h-0 overflow-y-auto px-5 py-4">
                  <IStringNameInput
                    inputRef={editingFieldNameInputRef}
                    onChange={setEditingFieldName}
                    value={editingFieldName}
                  />
                  {!conversionTargetType ? (
                    <div className="mt-4">
                      <FieldHelpSettings
                        disabled={isFieldRenameSaving}
                        help={editingFieldHelp}
                        onChange={setEditingFieldHelp}
                      />
                    </div>
                  ) : null}
                  {isEditingFormula && editingField ? (
                    <>
                      {draftRestored ? (
                        <p className="mt-2 text-muted-foreground text-xs" role="status">
                          {messages.formula.restored}
                        </p>
                      ) : null}
                      <Suspense fallback={formulaEditorFallback}>
                        <FormulaFieldEditor
                          fields={base.fields}
                          slug={editingField.slug}
                          value={editingFormulaOptions}
                          onChange={setEditingFormulaOptions}
                          onValidityChange={setIsEditingFormulaValid}
                          records={formulaSamplesQuery.data?.records ?? []}
                          isLoading={formulaSamplesQuery.isFetching}
                          loadError={
                            formulaSamplesQuery.error ? messages.formula.previewUnavailable : null
                          }
                          onRetry={() => void formulaSamplesQuery.refetch()}
                          disabled={isFieldRenameSaving}
                        />
                      </Suspense>
                    </>
                  ) : null}
                  {onConvertFieldType && editingField ? (
                    <FieldTypeConversionPanel
                      choiceMode={selectChoiceMode}
                      field={editingField}
                      onChoiceModeChange={setSelectChoiceMode}
                      onTargetTypeChange={setEditingFieldType}
                      preview={conversionPreviewQuery}
                      targetType={conversionTargetType}
                    />
                  ) : null}
                  {isEditingChoices ? (
                    <SelectChoicesEditor
                      disabled={isFieldRenameSaving}
                      drafts={editingChoiceDrafts}
                      onChange={setEditingChoiceDrafts}
                      removedNames={editingRemovedChoiceNames}
                    />
                  ) : null}
                  {isEditingDateOptions ? (
                    <div className="mt-4">
                      <DateFieldOptionsEditor
                        disabled={isFieldRenameSaving}
                        onChange={setEditingDateOptions}
                        value={editingDateOptions}
                      />
                    </div>
                  ) : null}
                  {isEditingLookup ? (
                    <div className="mt-4">
                      <LookupFieldConfig
                        base={base}
                        bases={bases}
                        disabled={isFieldRenameSaving}
                        key={editingFieldId}
                        mode="edit"
                        onChange={setEditingLookup}
                        orpc={orpc}
                        value={editingLookup}
                      />
                    </div>
                  ) : null}
                  {editingField?.type === "relation" && !conversionTargetType ? (
                    <RelationReverseSettings
                      base={base}
                      bases={bases}
                      disabled={isFieldRenameSaving || !onCreateReverseField}
                      field={editingField}
                      onChange={(next) => setEditingReverseDraft(next)}
                      targetBaseId={editingField.options.targetBaseId ?? ""}
                      value={{
                        enabled: editingReverseDraft.enabled,
                        name: editingReverseDraft.name ?? base.name,
                      }}
                    />
                  ) : null}
                  {fieldRenameError ? (
                    <div className="mt-3 text-rejected-strong text-sm">{fieldRenameError}</div>
                  ) : null}
                  <div className="mt-4 flex flex-wrap items-center justify-end gap-3 border-border/50 border-t pt-4">
                    <button
                      className="rounded-md border border-border/70 bg-card px-3 py-1.5 font-medium text-xs transition-colors hover:bg-accent disabled:opacity-50"
                      disabled={isFieldRenameSaving || isFieldConvertSaving}
                      onClick={closeFieldRenameDialog}
                      type="button"
                    >
                      {messages.common.cancel}
                    </button>
                    {conversionTargetType ? (
                      /* A convert is the one write on this screen where "propose
                         it" is the right main button — the contract says so
                         itself, because values that do not fit the new type are
                         dropped and are NOT recoverable from the change request.
                         Submit stays disabled until the dry run has answered. */
                      <SplitSubmitButton
                        changeRequestAction={{
                          label: messages.base.requestConvert,
                          loadingLabel: messages.common.submitting,
                          onSubmit: () => editingField && submitFieldConvert(editingField.id),
                          isLoading: isFieldConvertSaving,
                        }}
                        defaultAction="changeRequest"
                        disabled={
                          isFieldConvertSaving ||
                          !editingField ||
                          conversionPreviewQuery.isPending ||
                          Boolean(conversionPreviewQuery.error)
                        }
                        hint={messages.base.conversionHint}
                        immediateAction={{
                          label: messages.base.convertNow,
                          loadingLabel: messages.base.converting,
                          onSubmit: () =>
                            editingField &&
                            submitFieldConvert(editingField.id, { mergeImmediately: true }),
                          isLoading: isFieldConvertSaving,
                        }}
                      />
                    ) : (
                      <SplitSubmitButton
                        changeRequestAction={{
                          label: editingOptionsChanged
                            ? messages.base.requestFieldUpdate
                            : messages.base.requestRename,
                          loadingLabel: messages.common.submitting,
                          onSubmit: () => editingField && submitFieldEdit(editingField.id),
                          isLoading: isFieldRenameSaving,
                        }}
                        disabled={
                          isFieldRenameSaving ||
                          !editingField ||
                          (isEditingFormula && !isEditingFormulaValid)
                        }
                        hint={messages.common.requestReviewHint}
                        immediateAction={{
                          label: editingOptionsChanged
                            ? messages.base.updateFieldNow
                            : messages.base.renameNow,
                          loadingLabel: editingOptionsChanged
                            ? messages.base.updatingField
                            : messages.base.renaming,
                          onSubmit: () =>
                            editingField &&
                            submitFieldEdit(editingField.id, { mergeImmediately: true }),
                          isLoading: isFieldRenameSaving,
                        }}
                      />
                    )}
                  </div>
                </div>
              </DialogContent>
            </Dialog>

            <Dialog
              onOpenChange={(open) => {
                if (!open && !isFieldDeleteSaving) setDeletingFieldId(null);
              }}
              open={Boolean(pendingDeleteField)}
            >
              <DialogContent
                className="w-[calc(100%-2rem)] max-w-lg gap-0 p-0"
                onEscapeKeyDown={(event) => {
                  if (isFieldDeleteSaving) event.preventDefault();
                }}
                onPointerDownOutside={(event) => {
                  if (isFieldDeleteSaving) event.preventDefault();
                }}
                showCloseButton={!isFieldDeleteSaving}
              >
                <DialogHeader className="border-border/60 border-b px-5 py-4 pr-12 text-left">
                  <DialogTitle>
                    {messages.base.deleteField}:{" "}
                    {pendingDeleteField ? resolveIString(pendingDeleteField.name) : ""}
                  </DialogTitle>
                  <DialogDescription className="sr-only">
                    {messages.base.deleteFieldReversible}
                  </DialogDescription>
                </DialogHeader>
                <div className="px-5 py-4">
                  {/* Explain the deletion scope and whether this field can be restored. */}
                  <p className="text-sm">
                    {pendingDeleteField?.type === "lookup"
                      ? messages.base.deleteLookupFieldImpact
                      : pendingDeleteField?.type === "formula"
                        ? messages.base.deleteFormulaFieldImpact
                        : deleteImpactQuery.isPending
                          ? messages.base.deleteFieldCounting
                          : deleteImpactQuery.error
                            ? messages.base.deleteFieldCountUnavailable
                            : fmt(messages.base.deleteFieldImpact, {
                                count: deleteImpactQuery.data?.total ?? 0,
                                plural: (deleteImpactQuery.data?.total ?? 0) === 1 ? "" : "s",
                              })}
                  </p>
                  <p className="mt-2 text-muted-foreground text-xs">
                    {messages.base.deleteFieldReversible}
                  </p>
                  {hasBlockingFieldDependents && (
                    <p className="mt-2 text-rejected-strong text-sm" role="alert">
                      {hasFormulaDependents
                        ? messages.base.deleteFormulaFieldBlocked
                        : messages.base.deleteLookupFieldBlocked}
                    </p>
                  )}
                  <div className="mt-4 border-border/60 border-t pt-3">
                    <p className="font-medium text-sm">{messages.base.deleteFieldDependencies}</p>
                    {deleteViewsQuery.isPending ? (
                      <p className="mt-2 text-muted-foreground text-xs">
                        {messages.base.deleteFieldDependenciesLoading}
                      </p>
                    ) : deleteViewsQuery.error ? (
                      <div className="mt-2 space-y-2">
                        <p className="text-rejected-strong text-xs">
                          {messages.base.deleteFieldDependenciesUnavailable}
                        </p>
                        <button
                          className="rounded-md border px-2 py-1 text-xs disabled:opacity-50"
                          disabled={deleteViewsQuery.isFetching || isFieldDeleteSaving}
                          onClick={() => void deleteViewsQuery.refetch()}
                          type="button"
                        >
                          {messages.common.retry}
                        </button>
                      </div>
                    ) : fieldDependencies.length ? (
                      <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-sm">
                        {fieldDependencies.map((dependency, index) => (
                          <li
                            key={`${dependency.kind}-${dependency.base.id}-${dependency.view?.id ?? index}`}
                          >
                            <Link
                              className="text-primary underline underline-offset-2"
                              onClick={() => setDeletingFieldId(null)}
                              href={mergeSearchIntoHref(
                                dependency.view
                                  ? `/base/${dependency.base.slug}/${dependency.view.slug}`
                                  : `/base/${dependency.base.slug}/design`,
                                currentSearch,
                              )}
                            >
                              {dependency.view
                                ? resolveIString(dependency.name)
                                : `${dependency.base.name} / ${resolveIString(dependency.name)}`}
                            </Link>
                            <span className="text-muted-foreground">
                              {` · ${messages.base.deleteFieldDependencyKinds[dependency.kind]}`}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-2 text-muted-foreground text-xs">
                        {messages.base.deleteFieldDependenciesNone}
                      </p>
                    )}
                    <p className="mt-2 text-muted-foreground text-xs">
                      {messages.base.deleteFieldDependenciesScope}
                    </p>
                  </div>
                  {fieldDeleteError ? (
                    <div className="mt-3 text-rejected-strong text-sm">{fieldDeleteError}</div>
                  ) : null}
                  <div className="mt-4 flex flex-wrap items-center justify-end gap-3 border-border/50 border-t pt-4">
                    <button
                      className="rounded-md border border-border/70 bg-card px-3 py-1.5 font-medium text-xs transition-colors hover:bg-accent disabled:opacity-50"
                      disabled={isFieldDeleteSaving}
                      onClick={() => setDeletingFieldId(null)}
                      type="button"
                    >
                      {messages.common.cancel}
                    </button>
                    <SplitSubmitButton
                      changeRequestAction={{
                        label: messages.base.requestDeleteField,
                        loadingLabel: messages.common.submitting,
                        onSubmit: () =>
                          pendingDeleteField && submitFieldDelete(pendingDeleteField.id),
                        isLoading: isFieldDeleteSaving,
                      }}
                      defaultAction="changeRequest"
                      disabled={
                        isFieldDeleteSaving ||
                        hasBlockingFieldDependents ||
                        !pendingDeleteField ||
                        deleteViewsQuery.isPending ||
                        Boolean(deleteViewsQuery.error)
                      }
                      hint={messages.base.deleteFieldHint}
                      immediateAction={{
                        label: messages.base.deleteFieldNow,
                        loadingLabel: messages.common.deleting,
                        onSubmit: () =>
                          pendingDeleteField &&
                          submitFieldDelete(pendingDeleteField.id, { mergeImmediately: true }),
                        isLoading: isFieldDeleteSaving,
                      }}
                    />
                  </div>
                </div>
              </DialogContent>
            </Dialog>

            <Dialog
              onOpenChange={(open) => {
                if (!open) closeAddFieldDialog();
              }}
              open={isAddFieldOpen}
            >
              <DialogContent
                className={`max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] ${fieldType === "formula" ? "max-w-3xl" : "max-w-2xl"} grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0`}
                onEscapeKeyDown={(event) => {
                  if (isSaving) event.preventDefault();
                }}
                // Radix would focus the translations toggle rendered before the name field.
                onOpenAutoFocus={(event) => {
                  event.preventDefault();
                  addFieldNameInputRef.current?.focus();
                }}
                onPointerDownOutside={(event) => {
                  if (isSaving) event.preventDefault();
                }}
                showCloseButton={!isSaving}
              >
                <DialogHeader className="border-border/60 border-b px-5 py-4 pr-12 text-left">
                  <DialogTitle>{messages.base.addField}</DialogTitle>
                  <DialogDescription className="sr-only">
                    {messages.common.requestReviewHint}
                  </DialogDescription>
                </DialogHeader>
                <div className="min-h-0 overflow-y-auto px-5 py-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <IStringNameInput
                      inputRef={addFieldNameInputRef}
                      onChange={(next) => {
                        setFieldName(next);
                        if (!fieldSlug) {
                          setFieldSlug(
                            iStringParse(next)
                              .trim()
                              .toLowerCase()
                              .replace(/[^a-z0-9]+/g, "-")
                              .replace(/^-|-$/g, ""),
                          );
                        }
                      }}
                      value={fieldName}
                    />
                    <label className="block">
                      <span className="text-muted-foreground text-xs">{messages.common.slug}</span>
                      <input
                        className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 font-mono text-sm outline-none transition-colors focus:border-primary"
                        onChange={(event) => setFieldSlug(event.target.value)}
                        value={fieldSlug}
                      />
                    </label>
                    <label className="block">
                      <span className="text-muted-foreground text-xs">{messages.base.type}</span>
                      <select
                        className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary"
                        onChange={(event) => setFieldType(event.target.value as FieldType)}
                        value={fieldType}
                      >
                        {fieldTypeOptions.map((type) => (
                          <option key={type} value={type}>
                            {messages.fieldTypes[type]}
                          </option>
                        ))}
                      </select>
                    </label>
                    {fieldType === "code" ? (
                      <label className="block">
                        <span className="text-muted-foreground text-xs">
                          {messages.base.language}
                        </span>
                        <select
                          className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 font-mono text-sm outline-none transition-colors focus:border-primary"
                          onChange={(event) => setCodeLanguage(event.target.value)}
                          value={codeLanguage}
                        >
                          {[
                            "text",
                            "json",
                            "yaml",
                            "typescript",
                            "javascript",
                            "python",
                            "sql",
                            "bash",
                            "markdown",
                            "html",
                            "css",
                            "toml",
                            "xml",
                            "dockerfile",
                            "nginx",
                          ].map((lang) => (
                            <option key={lang} value={lang}>
                              {lang}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                    {fieldType === "relation" ? (
                      <label className="block">
                        <span className="text-muted-foreground text-xs">
                          {messages.base.targetBase}
                        </span>
                        <select
                          className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary"
                          onChange={(event) => setTargetBaseId(event.target.value)}
                          value={targetBaseId}
                        >
                          <option value="">{messages.base.selectBase}</option>
                          {bases.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                    {fieldType === "lookup" ? (
                      <div className="min-w-0 sm:col-span-2">
                        <LookupFieldConfig
                          base={base}
                          bases={bases}
                          disabled={isSaving}
                          mode="add"
                          onChange={(draft) => {
                            setLookupRelationSlug(draft.relationFieldSlug);
                            setLookupTargetSlug(draft.targetFieldSlug);
                            setLookupRollup(draft.rollup);
                          }}
                          onCreateRelation={() => {
                            setLookupDraftBeforeRelation({
                              name: fieldName,
                              slug: fieldSlug,
                              required: isRequired,
                            });
                            setFieldName("");
                            setFieldSlug("");
                            setIsRequired(false);
                            setFieldType("relation");
                          }}
                          orpc={orpc}
                          value={{
                            relationFieldSlug: lookupRelationSlug,
                            targetFieldSlug: lookupTargetSlug,
                            rollup: lookupRollup,
                          }}
                        />
                        {lookupAwaitingReview ? (
                          <p className="text-muted-foreground text-xs" role="status">
                            {messages.common.requestReviewHint}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                    {fieldType === "number" ? (
                      <label className="block">
                        <span className="text-muted-foreground text-xs">
                          {messages.base.format}
                        </span>
                        <select
                          className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary"
                          onChange={(event) =>
                            setNumberFormat(event.target.value as "plain" | "currency")
                          }
                          value={numberFormat}
                        >
                          <option value="plain">{messages.base.plainNumber}</option>
                          <option value="currency">{messages.base.currency}</option>
                        </select>
                      </label>
                    ) : null}
                    {fieldType === "number" && numberFormat === "currency" ? (
                      <label className="block">
                        <span className="text-muted-foreground text-xs">
                          {messages.base.currency}
                        </span>
                        <select
                          className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary"
                          onChange={(event) => setCurrencyCode(event.target.value)}
                          value={currencyCode}
                        >
                          {[
                            "USD",
                            "EUR",
                            "GBP",
                            "JPY",
                            "CNY",
                            "HKD",
                            "AUD",
                            "CAD",
                            "SGD",
                            "INR",
                          ].map((code) => (
                            <option key={code} value={code}>
                              {code}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </div>
                  {fieldType === "relation" ? (
                    <RelationReverseSettings
                      base={base}
                      bases={bases}
                      disabled={isSaving}
                      onChange={(next) => setReverseDraft(next)}
                      targetBaseId={targetBaseId}
                      value={{
                        enabled: reverseDraft.enabled,
                        name: reverseDraft.name ?? base.name,
                      }}
                    />
                  ) : null}
                  <div className="mt-4">
                    <FieldHelpSettings
                      disabled={isSaving}
                      help={fieldHelp}
                      onChange={setFieldHelp}
                    />
                  </div>
                  {fieldType === "select" || fieldType === "multiselect" ? (
                    <SelectChoicesEditor
                      disabled={isSaving}
                      drafts={choiceDrafts}
                      onChange={setChoiceDrafts}
                    />
                  ) : null}
                  {fieldType === "date" ? (
                    <div className="mt-4">
                      <DateFieldOptionsEditor
                        disabled={isSaving}
                        onChange={setDateOptions}
                        value={dateOptions}
                      />
                    </div>
                  ) : null}
                  {fieldType === "formula" ? (
                    <>
                      {draftRestored ? (
                        <p className="mt-2 text-muted-foreground text-xs" role="status">
                          {messages.formula.restored}
                        </p>
                      ) : null}
                      <Suspense fallback={formulaEditorFallback}>
                        <FormulaFieldEditor
                          fields={base.fields}
                          slug={fieldSlug}
                          value={formulaOptions}
                          onChange={setFormulaOptions}
                          onValidityChange={setIsFormulaValid}
                          records={formulaSamplesQuery.data?.records ?? []}
                          isLoading={formulaSamplesQuery.isFetching}
                          loadError={
                            formulaSamplesQuery.error ? messages.formula.previewUnavailable : null
                          }
                          onRetry={() => void formulaSamplesQuery.refetch()}
                          disabled={isSaving}
                        />
                      </Suspense>
                    </>
                  ) : null}
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-border/50 border-t pt-4">
                    <div className="flex flex-wrap gap-4 text-sm">
                      {fieldType !== "formula" ? (
                        <label className="inline-flex items-center gap-2 text-muted-foreground">
                          <input
                            checked={isRequired}
                            onChange={(event) => setIsRequired(event.target.checked)}
                            type="checkbox"
                          />
                          {messages.base.required}
                        </label>
                      ) : null}
                      {fieldType === "relation" ? (
                        <label className="inline-flex items-center gap-2 text-muted-foreground">
                          <input
                            checked={isMultiple}
                            onChange={(event) => setIsMultiple(event.target.checked)}
                            type="checkbox"
                          />
                          {messages.base.multiple}
                        </label>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-3">
                      <button
                        className="rounded-md border border-border/70 bg-card px-3 py-1.5 font-medium text-xs transition-colors hover:bg-accent disabled:opacity-50"
                        disabled={isSaving}
                        onClick={closeAddFieldDialog}
                        type="button"
                      >
                        {messages.common.cancel}
                      </button>
                      <SplitSubmitButton
                        changeRequestAction={{
                          label: messages.base.addFieldRequest,
                          loadingLabel: messages.common.submitting,
                          onSubmit: () => submit(),
                          isLoading: isSaving,
                        }}
                        disabled={isSaving || (fieldType === "formula" && !isFormulaValid)}
                        hint={messages.common.requestReviewHint}
                        immediateAction={{
                          label: messages.base.addFieldNow,
                          loadingLabel: messages.base.adding,
                          onSubmit: () => submit({ mergeImmediately: true }),
                          isLoading: isSaving,
                        }}
                      />
                    </div>
                  </div>
                  {formError ? (
                    <div className="mt-2 rounded-md border border-rejected/35 bg-rejected/17 p-3">
                      <div className="text-rejected-strong text-sm">{formError}</div>
                      {formErrorDetail?.recordIds && formErrorDetail.recordIds.length > 0 ? (
                        <div className="mt-2">
                          <div className="mb-1 text-rejected-strong text-xs font-medium">
                            {fmt(messages.base.recordsMissingValue, {
                              count: formErrorDetail.recordIds.length,
                            })}
                          </div>
                          <div className="space-y-0.5">
                            {formErrorDetail.recordIds.slice(0, 8).map((rid) => (
                              <div key={rid} className="font-mono text-rejected-strong text-xs">
                                {rid}
                              </div>
                            ))}
                            {formErrorDetail.recordIds.length > 8 ? (
                              <div className="text-rejected-strong text-xs">
                                {fmt(messages.base.andMore, {
                                  count: formErrorDetail.recordIds.length - 8,
                                })}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                      {formErrorDetail?.affectedRecordIds &&
                      formErrorDetail.affectedRecordIds.length > 0 ? (
                        <div className="mt-2">
                          <div className="mb-1 text-rejected-strong text-xs font-medium">
                            {fmt(messages.base.recordsReferencingRemovedChoices, {
                              count: formErrorDetail.affectedRecordIds.length,
                            })}
                          </div>
                          <div className="space-y-0.5">
                            {formErrorDetail.affectedRecordIds.slice(0, 8).map((rid) => (
                              <div key={rid} className="font-mono text-rejected-strong text-xs">
                                {rid}
                              </div>
                            ))}
                            {formErrorDetail.affectedRecordIds.length > 8 ? (
                              <div className="text-rejected-strong text-xs">
                                {fmt(messages.base.andMore, {
                                  count: formErrorDetail.affectedRecordIds.length - 8,
                                })}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </DialogContent>
            </Dialog>

            {deletedFields.length > 0 ? (
              <div>
                <div className="mb-2 flex flex-wrap items-end justify-between gap-3">
                  <div className="font-semibold text-sm">{messages.base.deletedFields}</div>
                  <span className="rounded-md bg-muted/55 px-2.5 py-1 text-muted-foreground text-xs">
                    {fmt(messages.base.deletedCount, { count: deletedFields.length })}
                  </span>
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_120px_80px] gap-3 border-border/50 border-b px-2 py-2 text-muted-foreground text-xs">
                  <div>{messages.common.name}</div>
                  <div>{messages.base.type}</div>
                  <div />
                </div>
                {deletedFields.map((field) => (
                  <div
                    className="grid min-h-12 grid-cols-[minmax(0,1fr)_120px_80px] items-center gap-3 rounded-md border-border/40 border-b px-2 py-2 text-sm"
                    key={field.id}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-muted-foreground">
                        {resolveIString(field.name)}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-muted-foreground text-xs">
                        {field.slug}
                      </div>
                    </div>
                    <div>
                      <span className="inline-flex max-w-full truncate rounded-md bg-muted/65 px-2 py-0.5 text-muted-foreground text-xs">
                        {messages.fieldTypes[field.type]}
                      </span>
                    </div>
                    <div className="flex justify-end">
                      <button
                        className="inline-flex items-center gap-1 rounded border border-border/60 bg-card px-2 py-1 text-xs transition-colors hover:bg-accent disabled:opacity-50"
                        disabled={restoringFieldId === field.id || !onRestoreField}
                        onClick={() => handleRestoreField(field.id)}
                        type="button"
                      >
                        <RotateCcw className="size-3" />
                        {restoringFieldId === field.id ? "…" : messages.common.restore}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          <aside className="space-y-3">
            <SidebarPanel title={messages.base.schema}>
              <PropertyRow label={messages.common.slug} value={base.slug} />
              <PropertyRow label={messages.common.fields} value={`${base.fields.length}`} />
              <PropertyRow
                label={messages.base.review}
                value={fmt(messages.base.approvalRequired, {
                  count: base.reviewPolicy.requiredApprovals,
                })}
              />
              <PropertyRow
                label={messages.common.created}
                value={formatFullTime(base.createdAt, locale)}
              />
            </SidebarPanel>
            {/* Provenance: a public form with anonymous submit queues record
                creates against THIS Base, and until now nothing on screen said
                so. Lives on the Design tab because that is where the Base's
                shape — and everything allowed to write into it — belongs. */}
            <FormsForBasePanel baseId={base.id} orpc={orpc} />
          </aside>
        </div>
      </section>
    </div>
  );
}

/**
 * Renders nothing: it only publishes this Base into the shared topbar's
 * per-node slots. The in-page "big name + description" block it used to draw
 * is gone — that identity now lives in the topbar breadcrumb, next to the Info
 * button, like every other node type.
 */
function BaseTopbarSlots({ base, orpc }: { base: BaseVO | null; orpc: BusabaseQueryUtils }) {
  // A public read-only visitor gets no node-management affordances: the server
  // refuses these mutations anyway (they aren't on the anonymous allowlist), so
  // showing them would only offer buttons that can't work.
  const isAnon = useIsAnonymousVisitor();
  // One "•••" menu, not a row of naked buttons. This header used to lay
  // Agent prompts / Permissions / Share / Delete out side by side, which
  // is four buttons of chrome above the actual Base. NodeActionsMenu
  // carries all four (it omits Rename for `nodeType === "base"` — a Base
  // renames through its Design Tab) and every other node-detail topbar
  // already uses it, so this also makes the Base page stop being the odd
  // one out. Pin stays outside: it's a stateful toggle whose pressed
  // state has to be visible at a glance, not a dialog launcher.
  // `mergeNodeDelete` already special-cases `node.type === "base"`
  // (archives the base + its records in lockstep), so Delete works here
  // unchanged. spaceId is not carried on BaseVO; the Share dialog
  // derives it from the current /dashboard/<spaceId>/… pathname.
  // Registered into the shared topbar (see `useRegisterTopbarNodeActions`)
  // instead of rendered in this in-page header, like every other node-detail
  // view's action cluster.
  useRegisterTopbarNodeActions(
    base && !isAnon ? (
      <>
        <NodeAgentPromptsButton
          orpc={orpc}
          nodeId={base.nodeId}
          nodeName={base.name}
          nodeType="base"
        />
        <NodeCommentsButton nodeId={base.nodeId} nodeName={base.name} orpc={orpc} />
        <NodePinButton
          payload={{ nodeId: base.nodeId }}
          tabId={nodeSidePanelTabId("base", base.nodeId)}
          tabType="base-preview"
          title={base.name}
        />
        <NodeActionsMenu
          nodeId={base.nodeId}
          nodeName={base.name}
          nodeSlug={base.slug}
          nodeType="base"
          orpc={orpc}
        />
      </>
    ) : null,
  );
  useRegisterTopbarNodeInfo(
    base
      ? {
          description: base.description,
          nodeId: base.nodeId,
          nodeName: base.name,
          nodeSlug: base.slug,
          nodeType: "base",
          orpc,
        }
      : null,
  );
  return null;
}

/**
 * Read-only overview shown when a Base is pinned to the side panel — not the
 * full `BaseDetailView` (that one needs a page's worth of mutation callbacks
 * wired up from `dashboard/index.tsx`, and drag/inline-edit interactions
 * don't fit a narrow panel anyway). Just enough to confirm "this is the right
 * Base" at a glance, plus a link to open it properly.
 */
function BaseSidePanelPreview({ orpc, payload }: SidePanelTabProps) {
  const messages = useCoreI18n();
  const currentSearch = useSearch();
  const { nodeId } = payload as { nodeId: string };
  // Just this Base (`bases.get` takes its nodeId), not every Base in the space.
  const baseQuery = useQuery({
    ...orpc.bases.get.queryOptions({ input: { baseId: nodeId } }),
    retry: retryUnlessNotFound,
  });
  const base = baseQuery.data ?? null;

  if (!base) {
    return baseQuery.isLoading ? (
      <NodeDetailSkeleton variant="doc" />
    ) : (
      <EmptyState
        body={fmt(messages.nodeDetail.baseNotFoundBody, { slug: nodeId })}
        title={messages.nodeDetail.baseNotFoundTitle}
      />
    );
  }

  return (
    <div className="flex h-full flex-col overflow-auto p-4">
      <h2 className="truncate font-medium text-sm">{base.name}</h2>
      {base.description ? (
        <RichText className="mt-1 text-muted-foreground text-xs">{base.description}</RichText>
      ) : null}
      <dl className="mt-4 flex flex-col gap-2">
        <PropertyRow label={messages.common.fields} value={String(base.fields.length)} />
      </dl>
      <Link
        className="mt-4 inline-flex items-center justify-center rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
        href={mergeSearchIntoHref(`/base/${base.slug}`, currentSearch)}
      >
        {messages.nodeDetail.openFullBase}
      </Link>
    </div>
  );
}
registerSidePanelTab("base-preview", BaseSidePanelPreview);

// Top bar holds only the page-level mode switch (Records / Design). The primary
// "New record" action lives in the records toolbar, right above the table.
export function BaseTopbarActions({
  activeTab,
  base,
  activeView,
  originView,
}: {
  activeTab: "records" | "design";
  base: BaseVO;
  activeView?: ViewVO | null;
  originView?: ViewVO | null;
}) {
  const messages = useCoreI18n();
  const currentSearch = useSearch();
  // The Design tab is schema editing (add/rename fields) — a public read-only
  // visitor has no business there and the mutations behind it are refused anyway.
  const isAnon = useIsAnonymousVisitor();

  // Icons only on a phone: the two labels alone left the Base's name one
  // character wide in the topbar. Each label stays as the link's name.
  return (
    <SegmentedControl as="nav">
      <SegmentedControlItem
        asChild
        selected={activeTab === "records"}
        className="max-sm:px-2 [&_svg]:size-3.5"
      >
        <FieldContextLink
          href={fieldRecordsHref(base.slug, currentSearch, activeView ?? originView)}
          title={messages.base.recordsTab}
        >
          <Table2 aria-hidden className="size-3.5 sm:hidden" />
          <span className="max-sm:sr-only">{messages.base.recordsTab}</span>
        </FieldContextLink>
      </SegmentedControlItem>
      {isAnon ? null : (
        <SegmentedControlItem
          asChild
          selected={activeTab === "design"}
          className="max-sm:px-2 [&_svg]:size-3.5"
        >
          <FieldContextLink
            href={fieldDesignHref(base.slug, currentSearch, activeView?.id ?? originView?.id)}
            title={messages.base.designTab}
          >
            <PencilRuler aria-hidden className="size-3.5 sm:hidden" />
            <span className="max-sm:sr-only">{messages.base.designTab}</span>
          </FieldContextLink>
        </SegmentedControlItem>
      )}
    </SegmentedControl>
  );
}
