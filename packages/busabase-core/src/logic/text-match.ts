import { and, or, type SQL, type SQLWrapper, sql } from "drizzle-orm";

/*
 * How search compares a query with stored text: record values, the text of
 * pages, the text of files. Reading long text is cheap; what is done with it
 * decides whether a search takes 50 ms or seconds. Per 1,000 texts of 5,000
 * characters: `strpos` 20 ms, ILIKE 80 ms (it folds the whole text through the
 * database locale), `to_tsvector` 700 ms.
 */

/** Ordinary search treats LIKE metacharacters as text; grep owns patterns. */
export const literalSearchPattern = (query: string): string =>
  `%${query.replace(/[\\%_]/g, "\\$&")}%`;

/** Lowercasing changes nothing (CJK, digits, symbols): LIKE and ILIKE agree, and LIKE skips the case folding. */
const isCaseless = (query: string): boolean => query.toLowerCase() === query.toUpperCase();

/** Every letter that has case is ASCII, so folding ASCII alone matches ILIKE. */
const hasOnlyAsciiCase = (query: string): boolean =>
  [...query].every((char) => char.toLowerCase() === char.toUpperCase() || char <= "\u007f");

/**
 * One run of letters/digits parses to a single lexeme. A value holding that
 * lexeme holds the query as a substring, so the substring test already finds
 * every full-text match.
 */
export const isSingleWord = (query: string): boolean => /^[\p{L}\p{N}]+$/u.test(query);

/**
 * Three letters or digits in a row, which is what a trigram index needs to
 * look something up. Counts Unicode characters: a two-character Chinese word
 * has none.
 */
export const hasTrigram = (query: string): boolean => /[\p{L}\p{N}]{3}/u.test(query);

/** `column` contains `text`, in the form a trigram index can answer. */
export const indexedContains = (column: SQLWrapper, text: string): SQL =>
  isCaseless(text)
    ? sql`${column} like ${literalSearchPattern(text)}`
    : sql`${column} ilike ${literalSearchPattern(text)}`;

/**
 * `column` contains `text`, as cheaply as the text allows. ILIKE folds the
 * whole value through the database locale on every row; folding under the C
 * collation (ASCII only) costs a fraction and gives the same answer when every
 * cased letter in `text` is ASCII, and caseless text needs no folding at all.
 * `strpos` is also invisible to the trigram indexes, so a pattern with no
 * trigrams can never turn into a read of the whole index across every space.
 */
export const scannedContains = (column: SQLWrapper, text: string): SQL =>
  isCaseless(text)
    ? sql`strpos(${column}, ${text}) > 0`
    : hasOnlyAsciiCase(text)
      ? sql`strpos(lower(${column} collate "C"), ${text.toLowerCase()}) > 0`
      : sql`strpos(lower(${column}), lower(${text})) > 0`;

/** `column` contains `text`: looked up when a trigram index can, read otherwise. */
export const containsText = (column: SQLWrapper, text: string): SQL =>
  hasTrigram(text) ? indexedContains(column, text) : scannedContains(column, text);

/**
 * Full-text match of a query of several words, for a full-text index to look
 * up: exact, so no text is read. `undefined` for a single word, where the
 * substring test finds all of it. Reading row by row, use `scannedTextMatch`.
 */
export const fullTextLookup = (column: SQLWrapper, query: string): SQL | undefined =>
  isSingleWord(query)
    ? undefined
    : sql`to_tsvector('simple', coalesce(${column}, '')) @@ plainto_tsquery('simple', ${query})`;

/**
 * The same match, reading row by row. It holds every word of the query as a
 * substring, so those cheap tests come first and `to_tsvector` parses only the
 * texts that pass them.
 */
const everyWordMatch = (column: SQLWrapper, query: string): SQL | undefined => {
  const fullText = fullTextLookup(column, query);
  if (!fullText) return undefined;
  const words = query.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return and(...words.map((word) => scannedContains(column, word)), fullText);
};

/** What ordinary search counts as a match in one text, for reading row by row. */
export const scannedTextMatch = (column: SQLWrapper, query: string): SQL =>
  or(scannedContains(column, query), everyWordMatch(column, query)) ?? sql`false`;
