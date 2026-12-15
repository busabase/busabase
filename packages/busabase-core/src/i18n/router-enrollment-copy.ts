import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

const english: readonly string[] = [
  "Router authorization was not completed. Try again.",
  "This step could not finish. Check your access and connection, then retry. Your pairing is retained.",
  "Allow pop-ups, then try authorization again.",
  "Connect via ACPRouter",
  "Authorize a Router workspace, then pair an agent running on your own machine.",
  "Loading authorizations…",
  "Retry loading authorizations",
  "Authorize Router workspace",
  "Router workspace authorized.",
  "Router workspace",
  "Agent on this machine",
  "Generate pairing command",
  "Run this command in a terminal on your own machine with Node.js and your agent installed and signed in.",
  "Command expires in",
  "This command contains a secret. Running it briefly exposes the token in local shell history and process listings. Do not share it.",
  "Copied",
  "Copy command",
  "Command expired. Generate a new command to pair again.",
  "Pairing restored. Check its status below, or cancel to generate a new command.",
  "Agent online. Finish pairing to make it ready.",
  "Paired. Waiting for the agent bridge…",
  "Pairing failed. Cancel and generate a new command.",
  "Waiting for local pairing…",
  "Retry status check",
  "Finish pairing",
  "Cancel pairing / generate another",
  "Agent ready. You can start a conversation.",
  "Start conversation",
  "Pair another device",
  "Working…",
  "Disconnecting — retry disconnect",
  "Pairing activation incomplete",
  "Disconnect this device?",
  "End this device’s active sessions and remove its connection. Conversation history is kept, and other devices stay connected.",
];

/** Kept together so the narrow integration does not load another locale's dashboard catalog. */
export const translations: Record<CoreLocale, readonly string[]> = localizedCopy(
  "router-enrollment-copy:translations",
  english,
);

const authorizationEnglish = [
  "Router authorization expired or could not be verified. Try again.",
  "This Router authorization was already used. Try again.",
  "Router authorization was declined. Try again when ready.",
  "Your session expired. Sign in again, then retry Router authorization.",
  "You no longer have permission to authorize this workspace.",
  "Router is temporarily unavailable. Try authorization again.",
  "Authorization window closed. Choose a saved workspace or try authorization again.",
  "Complete Router authorization in the new window…",
];

export const authorizationTranslations: Record<CoreLocale, readonly string[]> = localizedCopy(
  "router-enrollment-copy:authorizationTranslations",
  authorizationEnglish,
);

for (const [locale, values] of Object.entries(authorizationTranslations)) {
  if (values.length !== authorizationEnglish.length || values.some((value) => !value)) {
    throw new Error(`Incomplete Router authorization copy for ${locale}`);
  }
}

for (const [locale, values] of Object.entries(translations)) {
  if (values.length !== english.length || values.some((value) => !value)) {
    throw new Error(`Incomplete Router enrollment copy for ${locale}`);
  }
}

export function routerEnrollmentText(locale: CoreLocale, message: string): string {
  const index = english.indexOf(message);
  if (index >= 0) return translations[locale][index] ?? message;
  const authorizationIndex = authorizationEnglish.indexOf(message);
  return authorizationIndex < 0
    ? message
    : (authorizationTranslations[locale][authorizationIndex] ?? message);
}
