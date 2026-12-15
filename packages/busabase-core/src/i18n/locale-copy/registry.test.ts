import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// Loads every locale catalog, which registers each locale's copy.
import "../catalog";
import { siteEnvironmentMessages } from "../site-environment";
import { localizedCopyRecords } from "./registry";

// Records are declared when their module first loads; load every i18n module so none is missed.
const i18nDir = join(dirname(fileURLToPath(import.meta.url)), "..");
await Promise.all(
  readdirSync(i18nDir)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .map((file) => import(join(i18nDir, file))),
);

const keyShape = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(keyShape);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, keyShape(child)]),
    );
  }
  return typeof value;
};

describe("locale copy split out of the shared chunk", () => {
  it("fills every non-English locale of every record with its own copy, shaped like English", () => {
    const records = localizedCopyRecords();
    expect(records.size).toBeGreaterThanOrEqual(18);
    for (const [id, record] of records) {
      for (const [locale, copy] of Object.entries(record)) {
        if (locale === "en") continue;
        expect(copy, `${id} ${locale} still falls back to English`).not.toBe(record.en);
        expect(keyShape(copy), `${id} ${locale}`).toEqual(keyShape(record.en));
      }
    }
  });

  it("serves the translation through the original export", () => {
    expect(siteEnvironmentMessages["zh-CN"].cancel).toBe("取消");
    expect(siteEnvironmentMessages.en.cancel).toBe("Cancel");
  });
});
