"use client";

import type {
  AirAppSiteDirectValueInput,
  AirAppSiteDirectValueVO,
} from "busabase-contract/domains/airapp/contract";
import {
  type VaultRow,
  VaultSettingsPanel,
  type VaultSettingsPanelLabels,
} from "busabase-core/domains/vault/components";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "kui/alert-dialog";
import { Button } from "kui/button";
import { Label } from "kui/label";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useCoreI18n } from "../../../i18n";

export type DirectValueDraft = AirAppSiteDirectValueInput & {
  rowId: string;
  hasValue?: boolean;
  status?: AirAppSiteDirectValueVO["status"];
  savedKind?: AirAppSiteDirectValueVO["kind"];
};

type SiteEnvironmentCopy = ReturnType<typeof useCoreI18n>["airapp"]["site"]["environment"];

const panelLabels = (copy: SiteEnvironmentCopy): VaultSettingsPanelLabels => ({
  loading: () => copy.loading,
  loadFailed: () => copy.loadFailed,
  noSecrets: () => copy.empty,
  noVariables: () => copy.empty,
  nameLabel: () => copy.name,
  valueLabel: () => copy.value,
  valuePlaceholder: () => copy.newValuePlaceholder,
  descriptionLabel: () => copy.name,
  descriptionPlaceholder: () => "",
  secretsTab: () => copy.secret,
  variablesTab: () => copy.variable,
  addSecret: () => copy.addVariable,
  addVariable: () => copy.addVariable,
  clear: () => copy.removeVariable,
  save: () => copy.save,
  saving: () => copy.saving,
});

export function AirAppSiteDirectValues({
  rows,
  stored,
  unbound = [],
  id,
  onChange,
}: {
  rows: DirectValueDraft[];
  stored: AirAppSiteDirectValueVO[];
  unbound?: AirAppSiteDirectValueVO[];
  id: string;
  onChange: (rows: DirectValueDraft[]) => void;
}) {
  const copy = useCoreI18n().airapp.site.environment;
  const [removing, setRemoving] = useState<DirectValueDraft | null>(null);
  const panelRows: VaultRow[] = rows.map((row) => ({
    id: `${id}-${row.rowId}`,
    kind: row.kind,
    key: row.envName,
    value: row.value,
    description: "",
    access: {},
  }));
  const findDraft = (panelId: string) => rows.find((row) => `${id}-${row.rowId}` === panelId);
  const updateDraft = (panelId: string, patch: Partial<DirectValueDraft>) => {
    const draft = findDraft(panelId);
    if (!draft) return;
    onChange(rows.map((row) => (row.rowId === draft.rowId ? { ...row, ...patch } : row)));
  };
  const removeDraft = (draft: DirectValueDraft) => {
    if (stored.some((item) => item.vaultItemId === draft.vaultItemId)) setRemoving(draft);
    else onChange(rows.filter((row) => row.rowId !== draft.rowId));
  };
  const labels: VaultSettingsPanelLabels = {
    ...panelLabels(copy),
    valuePlaceholder: (row) =>
      row && findDraft(row.id)?.vaultItemId ? copy.valuePlaceholder : copy.newValuePlaceholder,
  };

  return (
    <>
      <VaultSettingsPanel
        accessFlags={[]}
        activeItemTab="secrets"
        isError={false}
        isLoading={false}
        isSaving={false}
        labels={labels}
        onActiveItemTabChange={() => undefined}
        onAddRow={() => undefined}
        onClear={() => undefined}
        onRemoveRow={(panelId) => {
          const draft = findDraft(panelId);
          if (draft) removeDraft(draft);
        }}
        onSave={() => undefined}
        onUpdateRow={(panelId, patch) => {
          const directPatch: Partial<DirectValueDraft> = {};
          if (patch.key !== undefined) directPatch.envName = patch.key;
          if (patch.kind !== undefined) directPatch.kind = patch.kind;
          if (patch.value !== undefined || "value" in patch) directPatch.value = patch.value;
          updateDraft(panelId, directPatch);
        }}
        renderRowAction={(row) => {
          const draft = findDraft(row.id);
          return (
            <Button
              aria-label={`${copy.removeVariable}: ${row.key || copy.name}`}
              className="self-end"
              data-airapp-site-direct-remove=""
              onClick={() => draft && removeDraft(draft)}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <Trash2 aria-hidden="true" className="size-3.5" />
            </Button>
          );
        }}
        renderRowExtra={(row) => {
          const draft = findDraft(row.id);
          if (!draft) return null;
          const source =
            stored.find((item) => item.vaultItemId === draft.vaultItemId) ??
            unbound.find((item) => item.vaultItemId === draft.vaultItemId);
          const status = source?.status ?? draft.status;
          const hasValue = source?.hasValue ?? draft.hasValue;
          return (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                {draft.value === "" ? (
                  <span className="text-muted-foreground text-xs" data-airapp-site-direct-empty="">
                    {copy.valueCleared}
                  </span>
                ) : draft.vaultItemId && draft.value === undefined && status === "ready" ? (
                  <span className="text-muted-foreground text-xs" data-airapp-site-direct-saved="">
                    {hasValue ? copy.valueSaved : copy.valueSavedEmpty}
                  </span>
                ) : null}
                {status === "missing" ? (
                  <p className="text-destructive text-xs" role="alert">
                    {copy.directMissing}
                  </p>
                ) : status === "runtime-disabled" ? (
                  <p className="text-destructive text-xs" role="alert">
                    {copy.directRuntimeDisabled}
                  </p>
                ) : null}
              </div>
              <Button
                data-airapp-site-direct-clear=""
                onClick={() => updateDraft(row.id, { value: "" })}
                size="sm"
                type="button"
                variant="outline"
              >
                {copy.clearValue}
              </Button>
            </div>
          );
        }}
        renderRowInputProps={(row, field) =>
          field === "key"
            ? {
                "data-airapp-site-direct-name": "",
                maxLength: 128,
                autoComplete: "off",
                spellCheck: false,
              }
            : {
                "data-airapp-site-direct-value": "",
                maxLength: 8192,
                autoComplete: row.kind === "secret" ? "new-password" : "off",
                spellCheck: false,
              }
        }
        renderRowProps={(row) => ({
          "data-airapp-site-direct-row": "",
          "data-row-id": row.id,
        })}
        renderRowKind={(row) => {
          const draft = findDraft(row.id);
          if (!draft) return null;
          const source =
            stored.find((item) => item.vaultItemId === draft.vaultItemId) ??
            unbound.find((item) => item.vaultItemId === draft.vaultItemId);
          const secretTypeLocked = (source?.kind ?? draft.savedKind) === "secret";
          return (
            <div className="space-y-1.5">
              <Label htmlFor={`${row.id}-kind`}>{copy.kind}</Label>
              <select
                className="h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                data-airapp-site-direct-kind=""
                id={`${row.id}-kind`}
                onChange={(event) =>
                  updateDraft(row.id, {
                    kind: event.target.value === "variable" ? "variable" : "secret",
                  })
                }
                value={row.kind}
              >
                <option value="secret">{copy.secret}</option>
                <option disabled={secretTypeLocked} value="variable">
                  {copy.variable}
                </option>
              </select>
              {secretTypeLocked ? (
                <p className="text-muted-foreground text-xs">{copy.secretTypeLocked}</p>
              ) : null}
            </div>
          );
        }}
        normalizeValue={(row, value) =>
          findDraft(row.id)?.vaultItemId && value === "" ? undefined : value
        }
        rows={panelRows}
        showDescription={false}
        showFooter={false}
        showItemTabs={false}
        showSecrets={false}
        variant="boxed"
      />
      <AlertDialog
        open={Boolean(removing)}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{copy.directRemovalTitle}</AlertDialogTitle>
            <AlertDialogDescription>{copy.directRemovalDescription}</AlertDialogDescription>
          </AlertDialogHeader>
          <p className="break-all font-mono text-sm">{removing?.envName}</p>
          <AlertDialogFooter>
            <Button onClick={() => setRemoving(null)} type="button" variant="outline">
              {copy.cancel}
            </Button>
            <Button
              data-airapp-site-direct-confirm-remove=""
              onClick={() => {
                if (removing) onChange(rows.filter((row) => row.rowId !== removing.rowId));
                setRemoving(null);
              }}
              type="button"
              variant="destructive"
            >
              {copy.confirmRemove}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
