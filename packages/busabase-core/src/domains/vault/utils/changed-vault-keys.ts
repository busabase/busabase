import type { VaultItemVO } from "busabase-contract/domains/vault/types";

/** The names somebody added, changed or removed in a Vault. Never what is in them. */
export const changedVaultKeys = (before: VaultItemVO[], after: VaultItemVO[]): string[] => {
  const stamp = (items: VaultItemVO[]) =>
    new Map(items.map((item) => [item.id, `${item.key} ${item.updatedAt}`]));
  const old = stamp(before);
  const current = stamp(after);
  return [
    ...new Set([
      ...before.filter((item) => !current.has(item.id)).map((item) => item.key),
      ...after.filter((item) => old.get(item.id) !== current.get(item.id)).map((item) => item.key),
    ]),
  ].sort();
};
