import { mapPublishedPageRecord, mapPublishedPostRecord } from "./content";
import type { CmsPathHelpers } from "./routing";
import type { BusabaseCmsRecord } from "./source";

/**
 * What stops a published CMS record from being the page its author expects.
 *
 * The site skips a record it cannot validate and serves one record per path, both silently: the
 * author sees "published" while the URL answers 404 or shows another article. This names those
 * records, from the same mapper and path rules the site reads with. Pure: run it on live
 * records, or on live records plus the ones about to be written.
 */
export type CmsRecordProblemKind =
  | "invalid-fields"
  | "wrong-path"
  | "duplicate-path"
  | "other-site";

export interface CmsRecordProblem {
  kind: CmsRecordProblemKind;
  recordIds: string[];
  path: string;
  message: string;
}

export interface AuditCmsRecordsOptions {
  kind: "post" | "page";
  helpers: Pick<CmsPathHelpers, "parsePath" | "isBlogPostPath">;
  /** The site's public origin. A `canonical-url` on another host is reported. */
  siteUrl: string;
}

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

const describeInvalid = (error: unknown): string => {
  const cause = error instanceof Error ? error.cause : undefined;
  const issues = (cause as { issues?: Array<{ path: PropertyKey[]; message: string }> } | undefined)
    ?.issues;
  return issues
    ? issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")
    : error instanceof Error
      ? error.message
      : String(error);
};

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

export const auditCmsRecords = (
  records: readonly BusabaseCmsRecord[],
  { kind, helpers, siteUrl }: AuditCmsRecordsOptions,
): CmsRecordProblem[] => {
  const problems: CmsRecordProblem[] = [];
  const active = records.filter((record) => record.status === "active");
  const byPath = new Map<string, BusabaseCmsRecord[]>();
  const report = (problemKind: CmsRecordProblemKind, record: BusabaseCmsRecord, message: string) =>
    problems.push({
      kind: problemKind,
      recordIds: [record.id],
      path: textOf(record.headCommit.payload.path),
      message,
    });

  for (const record of active) {
    const fields = record.headCommit.payload;
    const path = textOf(fields.path);
    byPath.set(path, [...(byPath.get(path) ?? []), record]);
    if (fields.status !== "published") continue;

    try {
      if (kind === "post") mapPublishedPostRecord(record);
      else mapPublishedPageRecord(record);
    } catch (error) {
      report("invalid-fields", record, describeInvalid(error));
    }

    const parsed = helpers.parsePath(path);
    if (!parsed) {
      report("wrong-path", record, "not a path this site serves (is the default locale prefixed?)");
    } else if (parsed.locale !== fields.locale) {
      report("wrong-path", record, `a ${parsed.locale} path on a ${textOf(fields.locale)} record`);
    } else if (helpers.isBlogPostPath(path) !== (kind === "post")) {
      report("wrong-path", record, kind === "post" ? "not under /blog/" : "/blog/ is for Posts");
    }

    const canonicalHost = hostOf(textOf(fields["canonical-url"]));
    if (canonicalHost && canonicalHost !== hostOf(siteUrl)) {
      report("other-site", record, `canonical-url is on ${canonicalHost}`);
    }
  }

  // Any status counts: a path lookup returns one record, so a draft can hide a published twin.
  for (const [path, owners] of byPath) {
    const published = owners.some((record) => record.headCommit.payload.status === "published");
    if (owners.length < 2 || !published) continue;
    problems.push({
      kind: "duplicate-path",
      recordIds: owners.map((record) => record.id),
      path,
      message: `${owners.length} records share this path; the site serves only one`,
    });
  }
  return problems;
};
