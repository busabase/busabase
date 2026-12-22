/**
 * Template search, shared by the Dashboard Template Center and the public
 * gallery so the same query finds the same templates in both.
 *
 * Pure and isomorphic: the public gallery builds the search text on the server
 * (where the full, every-locale card is) and matches in the browser.
 */
import type { TemplateCardVO } from "busabase-contract/domains/templates/types";
import { iStringConcat } from "openlib/i18n/i-string";

type SearchableTemplate = Pick<
  TemplateCardVO,
  "name" | "displayName" | "description" | "category" | "tags"
>;

/**
 * Everything a query may hit, in every locale the template declares — someone
 * on the Chinese page who types an English word still finds the template.
 */
export const templateSearchText = (template: SearchableTemplate): string =>
  [
    template.name,
    iStringConcat(template.displayName ?? ""),
    iStringConcat(template.description),
    template.category,
    ...template.tags,
  ]
    .join(" ")
    .toLowerCase();

/** Every whitespace-separated word of the query must appear; an empty query matches all. */
export const matchesTemplateSearch = (searchText: string, query: string): boolean =>
  query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => searchText.includes(word));

export const filterTemplates = <T extends SearchableTemplate>(
  templates: readonly T[],
  query: string,
): T[] =>
  query.trim()
    ? templates.filter((template) => matchesTemplateSearch(templateSearchText(template), query))
    : [...templates];
