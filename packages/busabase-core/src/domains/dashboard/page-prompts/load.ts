import type { CoreLocale } from "../../../i18n/locales";
import type { PagePromptCopy } from "./catalog";

/** One file per language, so a reader downloads their own and no other. */
const LOADERS: Record<CoreLocale, () => Promise<{ copy: PagePromptCopy }>> = {
  en: () => import("./en"),
  "zh-CN": () => import("./zh-CN"),
  "zh-TW": () => import("./zh-TW"),
  ja: () => import("./ja"),
  ko: () => import("./ko"),
  es: () => import("./es"),
  pt: () => import("./pt"),
  vi: () => import("./vi"),
  fr: () => import("./fr"),
  de: () => import("./de"),
};

const loaded = new Map<CoreLocale, PagePromptCopy>();

export const loadedPagePromptCopy = (locale: CoreLocale): PagePromptCopy | null =>
  loaded.get(locale) ?? null;

export const loadPagePromptCopy = async (locale: CoreLocale): Promise<PagePromptCopy> => {
  const known = loaded.get(locale);
  if (known) return known;
  const { copy } = await LOADERS[locale]();
  loaded.set(locale, copy);
  return copy;
};
