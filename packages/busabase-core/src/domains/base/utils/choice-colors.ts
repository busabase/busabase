/** Alternate hues so consecutive automatic assignments are easy to tell apart. */
export const CHOICE_PRESETS = [
  { name: "blue", color: "#93C5FD" },
  { name: "orange", color: "#FDBA74" },
  { name: "green", color: "#86EFAC" },
  { name: "violet", color: "#C4B5FD" },
  { name: "red", color: "#FCA5A5" },
  { name: "teal", color: "#5EEAD4" },
  { name: "yellow", color: "#FDE047" },
  { name: "pink", color: "#F9A8D4" },
  { name: "brown", color: "#D6B59D" },
  { name: "slate", color: "#CBD5E1" },
] as const;

export const CHOICE_COLOR_CYCLE = CHOICE_PRESETS.map((preset) => preset.color);

export const normalizeChoiceHex = (color?: string): string | undefined => {
  if (typeof color !== "string" || !/^#[a-f0-9]{3}(?:[a-f0-9]{3})?$/i.test(color)) {
    return undefined;
  }
  const hex = color.toUpperCase();
  return hex.length === 4 ? hex.replace(/[A-F0-9]/g, (digit) => digit + digit) : hex;
};

// Compare contrast against black and white using the relative luminance of sRGB.
const linearChannel = (hex: string) => {
  const value = Number.parseInt(hex, 16) / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

/**
 * Whether a label on this `#RRGGBB` choice color reads better in black than in
 * white. Shared by the web badge and the mobile chip so both pick the same ink.
 */
export const choiceUsesDarkText = (hex: string): boolean => {
  const luminance =
    0.2126 * linearChannel(hex.slice(1, 3)) +
    0.7152 * linearChannel(hex.slice(3, 5)) +
    0.0722 * linearChannel(hex.slice(5, 7));
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05);
};

// Reserve the corresponding hue for legacy names without rewriting their stored value.
const legacyHues = new Map<string, string>([
  ["amber", "orange"],
  ["emerald", "green"],
  ["cyan", "teal"],
  ["indigo", "blue"],
  ["purple", "violet"],
  ["rose", "pink"],
  ["gray", "slate"],
]);

export const getChoicePreset = (color?: string) => {
  if (typeof color !== "string" || !color) return undefined;
  if (color.startsWith("#")) return normalizeChoiceHex(color);
  // Brown is available as a new HEX preset only. It was never a named token.
  if (color === "brown") return undefined;
  const name = legacyHues.get(color) ?? color;
  return CHOICE_PRESETS.find((preset) => preset.name === name)?.color;
};

const availableColor = (used: Set<string | undefined>, index: number) =>
  CHOICE_COLOR_CYCLE.find((color) => !used.has(color)) ??
  CHOICE_COLOR_CYCLE[index % CHOICE_COLOR_CYCLE.length];

export const nextChoiceColor = (choices: readonly { color?: string }[]): string =>
  availableColor(new Set(choices.map((choice) => getChoicePreset(choice.color))), choices.length);

/** Assign colors only to new choices; preserve explicitly supplied and legacy colors. */
export function colorNewChoices<T extends { id: string; color?: string }>(
  choices: readonly T[],
  previous: readonly { id: string }[] = [],
): T[] {
  const oldIds = new Set(previous.map((choice) => choice.id));
  const used = new Set(choices.map((choice) => getChoicePreset(choice.color)));
  return choices.map((choice, index) => {
    if (choice.color !== undefined || oldIds.has(choice.id)) return choice;
    const color = availableColor(used, index);
    used.add(color);
    return { ...choice, color };
  });
}
