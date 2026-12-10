interface RecordFilterInput {
  fieldSlug: string;
  fieldType?: string;
}

interface TypedField {
  slug: string;
  type: string;
}

/**
 * Field types whose omitted `fieldType` the server fills in from the Base's
 * schema: the ones whose stored text IS what the grid shows (the same text
 * types `records.count` pushes down exactly — `EXACT_TEXT_TYPES` in
 * queries.ts), plus `checkbox`, whose `is_true` compares the stored boolean.
 *
 * A number is left out on purpose. The grid shows it formatted ("$1,234.00"),
 * the projection stores "1234", so a `contains "1,234"` pushed down would drop
 * a row the caller's own narrowing keeps — the one thing a superset filter may
 * never do. `html` and `embed` are left out for the same reason (the grid
 * renders them as something other than their stored text). A caller that
 * passes `fieldType` itself is unaffected: its hint keeps its current meaning.
 */
const FILL_IN_TYPES = new Set([
  "text",
  "longtext",
  "markdown",
  "url",
  "email",
  "phone",
  "code",
  "appUser",
  "checkbox",
]);

/**
 * `records.list` view `filters`, with `fieldType` settled from the Bases being
 * listed where the caller left it off.
 *
 * The superset push-down (`buildPushableRecordFilter`) keys off `fieldType`, and
 * the contract has always marked it optional. So a caller that named a real
 * text field and left `fieldType` off — the shape the AirApp SDK examples use —
 * had its filter silently skipped: the server returned the Base's first page
 * unfiltered, with a `nextCursor`, and a "search by name" that only narrows that
 * page found nobody past it. `records.listPage`, `records.count` and
 * `records.groupBy` never had this gap: they resolve filters against the Base's
 * own field definitions. The same fix `resolveRecordSort` applied to `sort`.
 *
 * Unlike `sort`, nothing here becomes a 400. These filters are a best-effort
 * superset, and a filter the server cannot push down is still answered
 * correctly by the caller's narrowing — so an unknown slug, a slug whose type
 * differs between the Bases of a space-wide listing, or a type outside
 * `FILL_IN_TYPES` is simply left as it is (not pushed down), exactly as before.
 */
export const resolveRecordFilterFieldTypes = <T extends RecordFilterInput>(
  filters: readonly T[],
  bases: ReadonlyArray<{ fields: ReadonlyArray<TypedField> }>,
): T[] => {
  const typesBySlug = new Map<string, Set<string>>();
  for (const base of bases) {
    for (const field of base.fields) {
      const types = typesBySlug.get(field.slug) ?? new Set<string>();
      types.add(field.type);
      typesBySlug.set(field.slug, types);
    }
  }
  return filters.map((filter) => {
    if (filter.fieldType) return filter;
    const types = typesBySlug.get(filter.fieldSlug);
    if (types?.size !== 1) return filter;
    const [type] = types;
    return type && FILL_IN_TYPES.has(type) ? { ...filter, fieldType: type } : filter;
  });
};
