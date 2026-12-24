"use client";

/**
 * Provide navigation feedback and each app's translations to fumadocs.
 * Leave RootProvider's onLocaleChange handler in place. Pushing the
 * prefix-free path directly can update the cookie without navigating in
 * production. The default handler pushes a locale-prefixed path, then
 * createDefaultLocaleRedirect in ./middleware.ts redirects the default
 * locale to its canonical URL.
 */

import type { I18nProviderProps } from "fumadocs-ui/contexts/i18n";
import type { Translations } from "fumadocs-ui/i18n";
import { RootProvider } from "fumadocs-ui/provider/next";
import { usePathname } from "next/navigation";
import type React from "react";
import { useEffect } from "react";
import { NavigationProgress } from "../ui/nprogress";

export interface LangLayoutClientProps<Locale extends string> {
  lang: Locale;
  children: React.ReactNode;
  /** `provider` returned by each app's `defineI18nUI(i18n, { translations })` call. */
  provider: (locale: Locale) => I18nProviderProps;
  /**
   * Forwarded verbatim to `RootProvider`'s `theme` prop. sandock-cloud sets
   * `{ forcedTheme: "dark" }`; buda sets `{ enabled: false }` (disables the
   * theme toggle entirely — buda has never shown a theme switcher on its
   * marketing pages). Other apps omit it.
   */
  theme?: React.ComponentProps<typeof RootProvider>["theme"];
  /**
   * Only buda sets this. Re-derives the active locale from the current URL
   * pathname (first segment) instead of trusting the `lang` prop directly.
   * Fixes `<html lang>` not updating after a locale switch — see `syncHtmlLang`
   * below, which depends on this resolved value.
   */
  resolvePathnameLocale?: { supportedLocales: readonly Locale[] };
  /**
   * Only buda sets this. Keeps `document.documentElement.lang` in sync with
   * the resolved locale (see `resolvePathnameLocale`).
   */
  syncHtmlLang?: boolean;
}

function resolveLocaleFromPathname<Locale extends string>(
  pathname: string,
  supportedLocales: readonly Locale[],
  fallback: Locale,
): Locale {
  const segment = pathname.split("/")[1];
  return supportedLocales.includes(segment as Locale) ? (segment as Locale) : fallback;
}

export function LangLayoutClient<Locale extends string>({
  lang,
  children,
  provider,
  theme,
  resolvePathnameLocale,
  syncHtmlLang,
}: LangLayoutClientProps<Locale>) {
  const pathname = usePathname();
  const currentLang = resolvePathnameLocale
    ? resolveLocaleFromPathname(pathname, resolvePathnameLocale.supportedLocales, lang)
    : lang;
  const i18nConfig = provider(currentLang);

  useEffect(() => {
    if (syncHtmlLang) document.documentElement.lang = currentLang;
  }, [currentLang, syncHtmlLang]);

  return (
    <RootProvider i18n={i18nConfig} {...(theme ? { theme } : {})}>
      {/* Sibling of the page, not a wrapper — see NavigationProgress for why. */}
      <NavigationProgress />
      {children}
    </RootProvider>
  );
}

/**
 * fumadocs' docs-search labels (the trigger button and the dialog input) for one
 * locale, to spread into that locale's `defineI18nUI` entry.
 *
 * fumadocs keys its UI strings by the English source text plus a context
 * suffix, and `defineI18nUI` types them as `Record<string, string>` — so when
 * the old `search` key was renamed, every app kept passing it, it still
 * compiled, and the search box silently fell back to English in every locale.
 * `satisfies` turns the next rename into a compile error here instead.
 */
export const docsSearchLabels = (label: string) =>
  ({
    "Search(search trigger)": label,
    "Search(search dialog)": label,
  }) satisfies Partial<Translations>;
