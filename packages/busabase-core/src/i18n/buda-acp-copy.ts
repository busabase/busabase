import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

const english = {
  action: "Connect via ACP",
  options: "More Buda connection options",
  oauth: "Sign in to Buda (OAuth)",
  hint: "Enter your Buda ACP endpoint, agent ID, and API token.",
  endpoint: "ACP WebSocket endpoint",
  agentId: "Agent ID",
  token: "API token",
  submit: "Connect",
  connecting: "Connecting…",
  cancel: "Cancel",
};

type BudaAcpCopy = typeof english;
export const translations: Record<CoreLocale, BudaAcpCopy> = localizedCopy(
  "buda-acp-copy:translations",
  english,
);

export const budaAcpCopy = (locale: CoreLocale): BudaAcpCopy => translations[locale];
