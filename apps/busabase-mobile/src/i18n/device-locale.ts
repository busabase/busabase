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
