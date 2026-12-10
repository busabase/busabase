/** Named colors shared by generated options and the field editor. */
export const CHOICE_COLOR_CYCLE = [
  "blue",
  "emerald",
  "amber",
  "violet",
  "rose",
  "cyan",
  "orange",
  "teal",
  "pink",
  "indigo",
  "slate",
] as const;

export const nextChoiceColor = (choices: readonly { color?: string }[]): string => {
  const used = new Set(choices.map((choice) => choice.color));
  return (
    CHOICE_COLOR_CYCLE.find((color) => !used.has(color)) ??
    CHOICE_COLOR_CYCLE[choices.length % CHOICE_COLOR_CYCLE.length]
  );
};

/** Assign colors only to new choices; preserve explicitly supplied and legacy colors. */
export function colorNewChoices<T extends { id: string; color?: string }>(
  choices: readonly T[],
  previous: readonly { id: string }[] = [],
): T[] {
  const oldIds = new Set(previous.map((choice) => choice.id));
  const result = [...choices];
  for (let i = 0; i < result.length; i++) {
    const choice = result[i];
    if (choice && choice.color === undefined && !oldIds.has(choice.id)) {
      result[i] = {
        ...choice,
        color: nextChoiceColor(result.slice(0, i).concat(result.slice(i + 1))),
      };
    }
  }
  return result;
}
