/**
 * Operation chips ("1. Create record", "Update view") take their color from the
 * contract registry's `tone`, which is written light-only:
 * `border-<hue>-200 bg-<hue>-50 text-<hue>-800`. On a dark page that renders a
 * near-white chip. This maps the tone's hue to the same borderless pill used by
 * select chips, with a dark variant, without editing every contract definition.
 *
 * Class strings are spelled out in full so Tailwind's source scan generates
 * them; a hue missing here falls back to the contract tone unchanged.
 */
const OPERATION_PILL_CLASS: Record<string, string> = {
  blue: "border-transparent bg-blue-500/10 text-blue-800 dark:bg-blue-400/15 dark:text-blue-300",
  emerald:
    "border-transparent bg-emerald-500/10 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-300",
  violet:
    "border-transparent bg-violet-500/10 text-violet-800 dark:bg-violet-400/15 dark:text-violet-300",
  teal: "border-transparent bg-teal-500/10 text-teal-800 dark:bg-teal-400/15 dark:text-teal-300",
  sky: "border-transparent bg-sky-500/10 text-sky-800 dark:bg-sky-400/15 dark:text-sky-300",
  red: "border-transparent bg-red-500/10 text-red-800 dark:bg-red-400/15 dark:text-red-300",
  indigo:
    "border-transparent bg-indigo-500/10 text-indigo-800 dark:bg-indigo-400/15 dark:text-indigo-300",
  rose: "border-transparent bg-rose-500/10 text-rose-800 dark:bg-rose-400/15 dark:text-rose-300",
  orange:
    "border-transparent bg-orange-500/10 text-orange-800 dark:bg-orange-400/15 dark:text-orange-300",
};

const TONE_HUE = /\bbg-([a-z]+)-50\b/;

export const getOperationPillClass = (tone: string): string => {
  const hue = TONE_HUE.exec(tone)?.[1];
  return (hue ? OPERATION_PILL_CLASS[hue] : undefined) ?? tone;
};
