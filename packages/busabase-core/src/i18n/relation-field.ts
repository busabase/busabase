import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

export const relationFieldMessages: Record<CoreLocale, { title: string }> = localizedCopy(
  "relation-field:relationFieldMessages",
  { title: 'Link records from "{name}"' },
);
