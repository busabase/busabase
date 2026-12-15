import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

const en = {
  title: "Row height",
  short: "Short",
  medium: "Medium",
  tall: "Tall",
  "extra-tall": "Extra tall",
  apply: "Apply",
  propose: "Submit for review",
  pending: "Row height submitted for review. It will change after approval and merge.",
  failed: "Could not save row height. Try again.",
};
type Messages = { [K in keyof typeof en]: string };

export const gridRowHeightMessages: Record<CoreLocale, Messages> = localizedCopy(
  "grid-row-height:gridRowHeightMessages",
  en,
);
