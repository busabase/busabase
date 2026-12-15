import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

const en = {
  automatic: "Automatically show new fields",
  automaticHint: "Keep explicitly hidden fields hidden. New fields appear in this view.",
  manualHint: "New fields stay hidden unless added from this view.",
  created: "Created and shown in the current view",
  pending: "Field submitted for review. It will appear after approval and merge.",
};

type FieldVisibilityMessages = { [K in keyof typeof en]: string };

export const fieldVisibilityMessages: Record<CoreLocale, FieldVisibilityMessages> = localizedCopy(
  "field-visibility:fieldVisibilityMessages",
  en,
);
