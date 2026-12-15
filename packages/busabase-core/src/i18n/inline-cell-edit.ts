import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

const en = {
  gridHelp:
    "Arrow keys and Tab move between cells. Press Enter or start typing to edit, Esc to cancel, Space to open the record.",
  saving: "Saving…",
  pending: "Waiting for review",
  pendingTitle:
    "Proposed: {value}. Waiting for review — the cell keeps its current value until it is approved.",
  submittedForReview:
    "Your access to this Base is Change request, so your edit to {field} was submitted for review and will take effect once approved.",
  savedAsChangeRequest:
    "Your edit to {field} was saved as a change request. It takes effect once the request is merged.",
  saveFailed: "Couldn't save {field}: {error} The cell was put back.",
  readOnlyCell: "{field} can't be edited in the table. Press Enter to open the record.",
  errorRequired: "{field} is required.",
  errorNumber: "Enter a number, like 129 or 129.50.",
  errorEmail: "Enter an email address, like name@example.com.",
  errorUrl: "Enter a full link starting with https://.",
  errorPhone: "Enter a phone number.",
  errorDate: "Enter a valid date.",
  errorChoice: "Pick one of the options.",
  errorInvalid: "This value can't be saved.",
  empty: "Empty",
};

export type InlineCellEditMessages = { [K in keyof typeof en]: string };

/** Kept together so in-cell editing copy is complete in every shared-dashboard locale. */
export const inlineCellEditMessages: Record<CoreLocale, InlineCellEditMessages> = localizedCopy(
  "inline-cell-edit:inlineCellEditMessages",
  en,
);
