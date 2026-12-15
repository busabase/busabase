import type { CoreLocale } from "../locales";

/**
 * Per-locale copy that used to sit inline next to its English source, every language in
 * every module. Those modules ride in the chunk every workspace page downloads, so each
 * visitor paid for nine languages they never see (~80 KB gzipped).
 *
 * Now a module keeps only English and declares its record with `localizedCopy`; the other
 * languages live in `./<locale>.ts`, which that locale's dashboard catalog (`../<locale>.ts`)
 * imports and registers. `CoreI18nProvider` suspends until the catalog has loaded, so by the
 * time anything renders in a locale, its copy is in place. Until then, and for any id a
 * locale file lacks, a record answers in English.
 */

type LocaleRecord = Record<CoreLocale, unknown>;
type NonEnglish = Exclude<CoreLocale, "en">;

const records = new Map<string, LocaleRecord>();
const registered = new Map<NonEnglish, Record<string, unknown>>();

const NON_ENGLISH: NonEnglish[] = ["zh-CN", "zh-TW", "ja", "ko", "es", "pt", "vi", "fr", "de"];

export function localizedCopy<T>(id: string, en: T): Record<CoreLocale, T> {
  const record = { en } as Record<CoreLocale, T>;
  for (const locale of NON_ENGLISH) {
    const copy = registered.get(locale)?.[id];
    record[locale] = copy === undefined ? en : (copy as T);
  }
  records.set(id, record);
  return record;
}

export function registerLocaleCopy(locale: NonEnglish, copies: Record<string, unknown>): void {
  registered.set(locale, copies);
  for (const [id, copy] of Object.entries(copies)) {
    const record = records.get(id);
    if (record) record[locale] = copy;
  }
}

/** Every record declared so far, by id. For the shape test only. */
export function localizedCopyRecords(): ReadonlyMap<string, Readonly<LocaleRecord>> {
  return records;
}
