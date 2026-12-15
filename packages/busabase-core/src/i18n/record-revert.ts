import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

/**
 * Record revert (History panel → "Revert to before this change" → preview
 * dialog). `reason*` keys localize the 409s `records.revertPreview` /
 * `records.changeRequest` return, keyed by the error's `data.reason`.
 *
 * Wording follows the code-review convention: a revert is a NEW change that
 * undoes earlier ones (zh 还原). "Restore" / 恢复 stays reserved for the Trash.
 */
const en = {
  undoCreation: "Restore initial record",
  creationDescription: "Restore the record to its initial state, undoing later changes.",
  creationHint: "Later changes will be undone; the creation is kept.",
  valuesHint: "The values below show the current contents and what will be written back.",
  moveToTrash: "Move to Trash",
  action: "Revert to before this change",
  actionShort: "Revert",
  badge: "Revert",
  title: "Revert to before this change",
  description:
    "Returns this record to how it was just before “{change}”. The revert is saved as a new change, so it can be reviewed, audited and reverted too.",
  loading: "Working out what would change…",
  undoneTitle: "Changes that will be undone ({count})",
  undoneHint:
    "Reverting to before a change also undoes every later change to this record, newest first.",
  selectedChange: "Selected change",
  resultTitle: "After the revert",
  deleteAfterRestoreResult:
    "The record goes back to the Trash, where it was before it was restored.",
  restoreResult: "This change deleted the record, so reverting it restores it from the Trash.",
  pendingTitle: "Pending changes are not affected ({count})",
  pendingHint:
    "They are not part of the record's current state. The revert leaves them as they are.",
  landsNow: "It takes effect immediately.",
  needsReview: "It will be submitted for review and takes effect once approved.",
  noPermission: "You need edit access to this record to revert it.",
  failedTitle: "This change can't be reverted",
  cancel: "Cancel",
  confirm: "Revert",
  confirmReview: "Submit for review",
  submitting: "Reverting…",
  done: "Reverted — the record is back to its earlier state.",
  submitted: "Revert submitted for review. It takes effect once approved.",
  failed: "Could not revert. Try again.",
  reasonFieldDeleted:
    "The field “{field}” was deleted after these changes, so its earlier value can't be restored. Nothing was changed.",
  reasonFieldTypeChanged:
    "The field “{field}” was converted to another type after these changes, so its earlier value no longer fits. Nothing was changed.",
  reasonRecordInTrash:
    "This record is in the Trash. Restore it first, or revert to before the change that deleted it.",
  reasonRestoreThenEdit:
    "The record was edited after it was restored. Revert to before those edits first, then to before the restore.",
  reasonNothing:
    "The record already matches its state before this change — there is nothing to revert.",
  reasonNotMerged: "Only changes that have landed can be reverted.",
  reasonPlanChanged:
    "The record changed after this preview was made, so nothing was submitted. The preview has been refreshed — check it and confirm again.",
};

type Messages = { [K in keyof typeof en]: string };

export const recordRevertMessages: Record<CoreLocale, Messages> = localizedCopy(
  "record-revert:recordRevertMessages",
  en,
);
