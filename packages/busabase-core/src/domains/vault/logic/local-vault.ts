import "server-only";

import type { VaultSettingsVO } from "busabase-contract/domains/vault/types";
import { getDb } from "../../../db";
import { insertAuditEvent } from "../../../logic/audit-writer";
import { changedVaultKeys } from "../utils/changed-vault-keys";
import {
  clearVaultSettings,
  getVaultSettings,
  updatePreviewFileCredential,
  updateVaultSettings,
} from "./vault-logic";

/**
 * The self-hosted edition's one Vault, which belongs to the whole space. Busabase
 * Cloud has several, mounts its own router and keeps its own log of them.
 *
 * What is written down is which keys changed, never a value.
 */
const LOCAL_VAULT_OWNER_ID = null;

export const readLocalVault = async (): Promise<VaultSettingsVO> =>
  getVaultSettings(await getDb(), LOCAL_VAULT_OWNER_ID);

export const saveLocalVault = async (input: { items: unknown[] }): Promise<VaultSettingsVO> =>
  (await getDb()).transaction(async (tx) => {
    const before = await getVaultSettings(tx, LOCAL_VAULT_OWNER_ID);
    const after = await updateVaultSettings(tx, LOCAL_VAULT_OWNER_ID, input);
    const keys = changedVaultKeys(before.items, after.items);
    if (keys.length > 0)
      await insertAuditEvent(tx, { action: "vault.updated", metadata: { keys } });
    return after;
  });

export const saveLocalPreviewFileKey = async (
  apiKey: string | null,
): Promise<{ success: boolean }> =>
  (await getDb()).transaction(async (tx) => {
    const saved = await updatePreviewFileCredential(tx, LOCAL_VAULT_OWNER_ID, apiKey);
    await insertAuditEvent(tx, {
      action: "vault.updated",
      metadata: { keys: ["PreviewFile"], removed: apiKey === null },
    });
    return saved;
  });

export const clearLocalVault = async (): Promise<{ success: boolean }> =>
  (await getDb()).transaction(async (tx) => {
    const { items } = await getVaultSettings(tx, LOCAL_VAULT_OWNER_ID);
    const cleared = await clearVaultSettings(tx, LOCAL_VAULT_OWNER_ID);
    if (items.length > 0)
      await insertAuditEvent(tx, { action: "vault.cleared", metadata: { count: items.length } });
    return cleared;
  });
