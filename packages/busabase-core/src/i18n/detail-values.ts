import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

export const detailValuesMessages: Record<CoreLocale, { count: string }> = localizedCopy(
  "detail-values:detailValuesMessages",
  { count: "{count} values" },
);
