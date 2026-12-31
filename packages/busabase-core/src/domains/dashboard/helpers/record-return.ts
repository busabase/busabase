import { mergeSearchIntoHref } from "./link-search";
import { clearRecordFind } from "./record-find-url";
import { writeRecordPreviewId } from "./record-preview-url";
import { baseCrumbHref, withRecordLayout, withSourceView } from "./source-view-url";

/** Callers pass only the active, permission-filtered source view. */
export function recordDestinations(
  baseSlug: string,
  recordId: string,
  viewSlug: string | null,
  search: string,
  resetCollection: boolean,
) {
  const collection = baseCrumbHref(baseSlug, viewSlug);
  const params = new URLSearchParams(resetCollection ? clearRecordFind(search) : search);
  if (resetCollection) params.delete("recordPage");
  const preserved = params.toString();
  const page = `/base/${baseSlug}/${recordId}`;
  const sameRecord = (href: string) =>
    mergeSearchIntoHref(withRecordLayout(href, search), preserved);
  return {
    collection: mergeSearchIntoHref(collection, preserved),
    dialog: sameRecord(`${collection}?${writeRecordPreviewId("", recordId)}`),
    page: sameRecord(withSourceView(page, viewSlug)),
    edit: sameRecord(withSourceView(`${page}/edit`, viewSlug)),
  };
}
