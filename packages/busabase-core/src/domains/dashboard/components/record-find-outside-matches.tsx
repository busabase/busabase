import { useQuery } from "@tanstack/react-query";
import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import type { BaseVO, ViewVO } from "busabase-contract/types";
import { SPALink as Link } from "openlib/ui/dashboard";
import { useSearch } from "wouter";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { viewRecordHintMessages } from "../../../i18n/view-record-hints";
import { getRecordTitle } from "../helpers/change-request";
import { mergeSearchIntoHref } from "../helpers/link-search";
import { withSourceView } from "../helpers/source-view-url";
import type { RecordFindControl } from "../hooks/use-record-find";
import { useDashboardOrpc } from "../orpc-context";

/** How many matches outside the view are listed by title. */
export const RECORD_FIND_OUTSIDE_LIMIT = 5;

/** Where an empty find in a view looks again: the same Base, without the view. */
export interface RecordFindOutsideScope {
  client: Pick<BusabaseDashboardApiClient, "listRecordsPage">;
  baseId: string;
  baseSlug: string;
  /** The view the find ran in. Listed records link back with it as their source view. */
  viewSlug: string;
}

/** A scope only inside a saved view: without one, the find already covered the whole Base. */
export const recordFindOutsideScope = (
  client: Pick<BusabaseDashboardApiClient, "listRecordsPage"> | undefined,
  base: Pick<BaseVO, "id" | "slug"> | null | undefined,
  view: Pick<ViewVO, "slug"> | null | undefined,
): RecordFindOutsideScope | undefined =>
  client && base && view
    ? { client, baseId: base.id, baseSlug: base.slug, viewSlug: view.slug }
    : undefined;

/**
 * Shown under an empty find in a view: the same find over the whole Base,
 * without the view. A record an agent (or a teammate) created elsewhere often
 * sits outside the view the person is searching, and "No matching records"
 * alone reads as "it does not exist".
 *
 * One extra page read of at most five records, and only once the in-view find
 * has settled empty — the caller renders this only then. Without a view the
 * server searches every searchable field, not just the ones this view shows,
 * so the copy says "this table … not shown in this view" rather than blaming
 * the view's filters. Each title opens the record page with this view as its
 * source, where the record page explains a filter mismatch.
 */
export function RecordFindOutsideMatches({
  find,
  scope,
}: {
  find: Pick<RecordFindControl, "input" | "hasQuery" | "isPending">;
  scope: RecordFindOutsideScope;
}) {
  const orpc = useDashboardOrpc();
  const messages = useCoreI18n();
  const hintMessages = viewRecordHintMessages[useCoreLocale()];
  const currentSearch = useSearch();
  const input = find.input;
  const enabled = Boolean(find.hasQuery && !find.isPending && input?.query.trim());
  const outsideQuery = useQuery({
    enabled,
    // Under the canonical record-page prefix, so live sync refreshes it with the view.
    queryKey: [
      ...(orpc?.records.listPage.key() ?? ["busabase"]),
      "find-outside-view",
      scope.baseId,
      input,
    ],
    queryFn: () =>
      scope.client.listRecordsPage({
        baseId: scope.baseId,
        find: input,
        listMode: "table",
        page: 1,
        pageSize: RECORD_FIND_OUTSIDE_LIMIT,
      }),
    retry: false,
  });
  const result = enabled ? outsideQuery.data : undefined;
  if (!result || result.total === 0 || result.records.length === 0) return null;
  const count = `${result.total}${result.totalCapped ? "+" : ""}`;
  const more = result.total - result.records.length;
  return (
    <div
      className="mt-2 min-w-0 text-muted-foreground text-sm"
      data-testid="record-find-outside-view"
    >
      <p>
        {result.total === 1 && !result.totalCapped
          ? hintMessages.outsideOne
          : fmt(hintMessages.outsideMany, { count })}
      </p>
      <ul className="mt-1 min-w-0 space-y-0.5">
        {result.records.map((record) => {
          const title = getRecordTitle(record, messages);
          return (
            <li className="min-w-0" key={record.id}>
              <Link
                // Always underlined: this theme's primary is near-black, so color
                // alone would not read as a link (same style as "Clear find").
                className="block max-w-full truncate text-foreground underline underline-offset-2 hover:text-primary"
                href={mergeSearchIntoHref(
                  withSourceView(`/base/${scope.baseSlug}/${record.id}`, scope.viewSlug),
                  currentSearch,
                )}
                title={title}
              >
                {title}
              </Link>
            </li>
          );
        })}
        {more > 0 ? (
          <li data-testid="record-find-outside-more">
            {fmt(hintMessages.outsideMore, { count: `${more}${result.totalCapped ? "+" : ""}` })}
          </li>
        ) : null}
      </ul>
    </div>
  );
}
