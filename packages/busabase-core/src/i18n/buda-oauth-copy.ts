import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

const english = [
  "Buda authorization was not completed. Try again.",
  "Buda authorization expired or could not be verified. Try again.",
  "Buda authorization was declined. Try again when ready.",
  "Your session expired. Sign in again, then retry Buda authorization.",
  "You no longer have permission to connect Buda to this workspace.",
  "Buda is temporarily unavailable. Try authorization again.",
  "Authorization window closed. Check your saved connections or try again.",
  "Complete Buda authorization in the new window…",
] as const;

export const translations: Record<CoreLocale, readonly string[]> = localizedCopy(
  "buda-oauth-copy:translations",
  english,
);

const reasonIndexes: Record<string, number> = {
  invalid_state: 1,
  expired: 1,
  access_denied: 2,
  session_expired: 3,
  forbidden: 4,
  unavailable: 5,
  closed: 6,
  waiting: 7,
};

for (const [locale, values] of Object.entries(translations)) {
  if (values.length !== english.length || values.some((value) => !value)) {
    throw new Error(`Incomplete Buda authorization copy for ${locale}`);
  }
}

export function budaOauthText(locale: CoreLocale, reason: unknown): string {
  const index =
    typeof reason === "string" && Object.hasOwn(reasonIndexes, reason)
      ? (reasonIndexes[reason] ?? 0)
      : 0;
  return translations[locale][index] ?? english[index] ?? english[0];
}
