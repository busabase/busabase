import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

export const copy: Record<CoreLocale, { inspect: string; fallback: string }> = localizedCopy(
  "agent-prompt-context-copy:copy",
  {
    inspect: "Inspect prompt context",
    fallback:
      "This agent does not support embedded context. The complete prompt context was sent as text instead.",
  },
);

export const agentPromptContextCopy = (locale: CoreLocale) => copy[locale];
