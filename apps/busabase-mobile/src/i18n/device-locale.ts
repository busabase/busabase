import type { Locale } from "./messages";

/**
 * The app's language for a device that reports `native`. The New Architecture of React
 * Native no longer puts its locale on `NativeModules`, so there it is missing and what
 * `Intl` formats dates in decides; without that, every phone gets English.
 */
export const pickDeviceLocale = (native: unknown, intl: string | undefined): Locale => {
  const tag = typeof native === "string" && native ? native : (intl ?? "");
  return tag.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
};

/**
 * The language somebody chose on their iPhone, read with `Settings.get`. `Intl` cannot say it
 * there: iOS answers it with a language the app is made for, which is English for everybody.
 */
export const readIosLanguage = (read: (key: string) => unknown): string | undefined => {
  const languages = read("AppleLanguages");
  const tag = Array.isArray(languages) ? languages[0] : read("AppleLocale");
  return typeof tag === "string" ? tag : undefined;
};

/**
 * What dates are written in: the app's language, so a page is in one language. While the phone
 * has the same one, its own way of writing it stays ("30 Dec" and "Dec 30" are both English).
 */
export const pickDateLocale = (
  locale: Locale,
  phone: string = Intl.DateTimeFormat().resolvedOptions().locale,
): string => (phone.split("-")[0] === locale.split("-")[0] ? phone : locale);
