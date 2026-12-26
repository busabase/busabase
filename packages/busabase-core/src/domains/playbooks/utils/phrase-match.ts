/**
 * How one phrasing of a request is matched against one piece of playbook text.
 *
 * A whole-phrase hit is the strongest signal, but on its own it misses the
 * ordinary case: a skill named "Log a customer call" is not a superstring of
 * "log a call" or "log customer visit", so an agent that rephrased reasonably
 * found nothing and did the job without the team's skill. When the phrase is
 * not there, its words are compared instead.
 *
 * This still does not understand language: no synonyms, no translation. The
 * agent supplies those by sending several phrasings.
 */

/** Words that say nothing about which playbook is meant ("Use when…" opens most skill descriptions). */
const STOP_WORDS = new Set(
  "a an and any are as at be by can do for from get help how i in into is it me my need of on or our please so some team that the their this to up us use used using want we what when where which who will with you your".split(
    " ",
  ),
);

/** Scripts written without spaces: compared as overlapping character pairs. */
const UNSPACED = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー`;
const TOKEN_PATTERN = new RegExp(`[${UNSPACED}]+|(?:(?![${UNSPACED}])[\\p{L}\\p{M}\\p{N}])+`, "gu");
const UNSPACED_PATTERN = new RegExp(`^[${UNSPACED}]`, "u");

/** Shortest stem two word forms may share ("note"/"notes"), and the longest ending they may differ by. */
const MIN_STEM_CHARS = 4;
const MAX_ENDING_CHARS = 3;

interface Terms {
  words: Set<string>;
  pairs: Set<string>;
}

const termsOf = (text: string): Terms => {
  const words = new Set<string>();
  const pairs = new Set<string>();
  for (const token of text.toLowerCase().match(TOKEN_PATTERN) ?? []) {
    if (!UNSPACED_PATTERN.test(token)) {
      words.add(token);
      continue;
    }
    const chars = [...token];
    for (let i = 0; i + 1 < chars.length; i += 1) pairs.add(`${chars[i]}${chars[i + 1]}`);
  }
  return { words, pairs };
};

const isSameWord = (a: string, b: string): boolean => {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return (
    short.length >= MIN_STEM_CHARS &&
    long.length - short.length <= MAX_ENDING_CHARS &&
    long.startsWith(short)
  );
};

/**
 * True when enough of the phrase's words are in the text, in any order: at
 * least half of them, and never just one word out of several.
 */
export const matchesByWords = (phrase: string, text: string): boolean => {
  const wanted = termsOf(phrase);
  const words = [...wanted.words].filter((word) => !STOP_WORDS.has(word));
  const total = words.length + wanted.pairs.size;
  if (total === 0) return false;
  const found = termsOf(text);
  const textWords = [...found.words];
  const hits =
    words.filter((word) => textWords.some((candidate) => isSameWord(word, candidate))).length +
    [...wanted.pairs].filter((pair) => found.pairs.has(pair)).length;
  return hits >= Math.min(2, total) && hits * 2 >= total;
};
