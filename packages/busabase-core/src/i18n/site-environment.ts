import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

type SiteEnvironmentMessages = {
  unboundTitle: string;
  unboundDescription: string;
  adoptExisting: string;
  directSource: string;
  spaceSource: string;
  deploymentList: string;
  deploymentEmpty: string;
  deploymentDraft: string;
  directRemovalTitle: string;
  directRemovalDescription: string;
  confirmRemove: string;
  cancel: string;
  secretTypeLocked: string;
  bindingRemovalDescription: string;
  title: string;
  manageRequired: string;
  forbidden: string;
  unauthorized: string;
  addVariable: string;
  removeVariable: string;
  value: string;
  kind: string;
  clearValue: string;
  valuePlaceholder: string;
  newValuePlaceholder: string;
  valueSaved: string;
  valueSavedEmpty: string;
  valueCleared: string;
  directInvalid: string;
  directMissing: string;
  directRuntimeDisabled: string;
  openVault: string;
  openApiKeyVault: string;

  description: string;
  loading: string;
  loadFailed: string;
  retry: string;
  empty: string;
  noSources: string;
  add: string;
  remove: string;
  name: string;
  source: string;
  chooseSource: string;
  secret: string;
  variable: string;
  save: string;
  saving: string;
  saved: string;
  saveFailed: string;
  unsaved: string;
  pendingPreview: string;
  pendingLive: string;
  latestOnPublish: string;
  missing: string;
  runtimeDisabled: string;
  invalid: string;
  limit: string;
};

export const siteEnvironmentMessages: Record<CoreLocale, SiteEnvironmentMessages> = localizedCopy(
  "site-environment:siteEnvironmentMessages",
  {
    unboundTitle: "Saved but not used by this website",
    unboundDescription:
      "These items are saved in this website’s Vault but will not be deployed. Add an existing item without re-entering its value.",
    adoptExisting: "Add to website configuration",
    directSource: "Website Vault",
    spaceSource: "Space Vault",
    deploymentList: "Configuration for the next deployment",
    deploymentEmpty: "The next deployment will contain no custom configuration.",
    deploymentDraft: "Save these changes before preparing a preview or publishing.",
    directRemovalTitle: "Delete this saved item?",
    directRemovalDescription:
      "Saving will delete only the selected items from the website’s Vault and remove them from its next deployment. Other saved items remain. Existing deployments change only after publishing an update.",
    confirmRemove: "Delete item",
    cancel: "Cancel",
    secretTypeLocked:
      "A saved Secret cannot be converted to a Variable. Create a new Variable instead.",
    bindingRemovalDescription: "Removing a binding keeps the original Space Vault item.",

    manageRequired:
      "This website uses Space Vault items. A workspace owner or admin must prepare previews, publish, or roll back. Agent keys also need manage access.",
    forbidden:
      "You do not have permission to manage this website. Ask a workspace owner or admin for access.",
    unauthorized: "Sign in again to manage this website.",

    addVariable: "Add secret or variable",
    removeVariable: "Delete item",
    value: "Value",
    kind: "Type",
    clearValue: "Clear value",
    valuePlaceholder: "Saved; leave blank to keep",
    newValuePlaceholder: "Enter a value",
    valueSaved: "Saved; leave blank to keep",
    valueSavedEmpty: "Saved empty",
    valueCleared: "Will be saved empty",
    directInvalid:
      "Use a unique uppercase name with letters, digits and underscores. It cannot start with a digit or use a platform-reserved name.",
    directMissing: "This saved value was removed. Enter a replacement or remove this item.",
    directRuntimeDisabled:
      "Runtime access is disabled for this value. Enable it in Vault or remove this item.",
    openVault: "Open Vault",
    openApiKeyVault: "Open Agent key Vault",

    title: "Secrets & Variables",
    description:
      "Names, types and values for website items stay in sync with the website Vault. Bindings select Space Vault items. Save to include the selected items in the next deployment.",
    loading: "Loading Secrets & Variables…",
    loadFailed: "Could not load Secrets & Variables.",
    retry: "Try again",
    empty: "No Vault bindings yet.",
    noSources: "No runtime-enabled Space Vault items are available.",
    add: "Add binding",
    remove: "Remove binding",
    name: "Name",
    source: "Vault source",
    chooseSource: "Choose a Vault item",
    secret: "Secret",
    variable: "Variable",
    save: "Save",
    saving: "Saving…",
    saved: "Secrets & Variables saved. Deploy the website to apply them.",
    saveFailed: "Could not save. Your changes are still here; try again.",
    unsaved: "Unsaved changes",
    pendingPreview:
      "The preview uses earlier Vault settings. Prepare a new website preview to apply the latest settings.",
    pendingLive:
      "The live website uses earlier Vault settings. Publish an update to apply the latest settings.",
    latestOnPublish:
      "Publishing uses the latest Vault values, even if they changed after the preview.",
    missing: "This Vault item was removed. Choose another item or remove this binding.",
    runtimeDisabled:
      "Runtime access is disabled for this item. Choose another item or remove this binding.",
    invalid:
      "Use a unique name with letters, digits and underscores. It cannot start with a digit or use a platform-reserved name.",
    limit: "You can configure up to 100 items.",
  },
);
