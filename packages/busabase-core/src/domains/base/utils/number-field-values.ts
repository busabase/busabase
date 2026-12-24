/** The parts of a field definition this reads. */
interface NumberFieldDef {
  slug: string;
  type: string;
}

/**
 * Store what a number field holds as a number.
 *
 * Validation accepts numeric text (`"1.0"`, `"42"`), which is what a CSV import or an agent
 * commonly sends. Stored as text it reads back as a string: strict readers reject the record (21
 * published posts answered 404 over `"1.0"`), and numeric sort and filters skip it.
 *
 * Text a JS number cannot hold exactly (a 20-digit id) is kept as it was, because converting it
 * would silently change the value.
 */
export const coerceNumberFieldValues = (
  fields: Record<string, unknown>,
  defs: readonly NumberFieldDef[],
): Record<string, unknown> => {
  let result = fields;
  for (const def of defs) {
    if (def.type !== "number" || !Object.hasOwn(fields, def.slug)) continue;
    const value = fields[def.slug];
    if (typeof value !== "string" || value.trim() === "") continue;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || !fitsNumberExactly(value)) continue;
    if (result === fields) result = { ...fields };
    result[def.slug] = parsed;
  }
  return result;
};

/** Doubles keep 15 significant decimal digits; beyond that the stored digits could change. */
const fitsNumberExactly = (text: string): boolean => {
  const mantissa = text.trim().split(/e/i)[0] ?? "";
  return mantissa.replace(/\D/g, "").replace(/^0+/, "").length <= 15;
};
