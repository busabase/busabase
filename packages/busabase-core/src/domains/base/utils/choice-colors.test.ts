import { expect, it } from "vitest";
import {
  CHOICE_COLOR_CYCLE,
  choiceUsesDarkText,
  colorNewChoices,
  normalizeChoiceHex,
} from "./choice-colors";

it("colors new choices without changing existing or explicitly supplied colors", () => {
  const choices = [
    { id: "legacy", name: "Legacy" },
    { id: "custom", name: "Custom", color: "blue" },
    { id: "new", name: "New" },
    { id: "another", name: "Another" },
  ];
  expect(colorNewChoices(choices, [{ id: "legacy" }])).toEqual([
    choices[0],
    choices[1],
    { id: "new", name: "New", color: "#FDBA74" },
    { id: "another", name: "Another", color: "#86EFAC" },
  ]);
  expect(choices[2]).toEqual({ id: "new", name: "New" });
});

it("keeps explicit HEX and cycles through the palette in bulk creation", () => {
  const choices: { id: string; color?: string }[] = Array.from({ length: 21 }, (_, i) => ({
    id: String(i),
  }));
  const colors = colorNewChoices(choices).map((choice) => choice.color);
  expect(colors).toEqual([...CHOICE_COLOR_CYCLE, ...CHOICE_COLOR_CYCLE, CHOICE_COLOR_CYCLE[0]]);
  expect(colorNewChoices([{ id: "a" }, { id: "b", color: "#93c5fd" }])).toEqual([
    { id: "a", color: "#FDBA74" },
    { id: "b", color: "#93c5fd" },
  ]);
});

it("accepts only opaque three- or six-digit HEX", () => {
  expect(normalizeChoiceHex("#abc")).toBe("#AABBCC");
  expect(normalizeChoiceHex("#99f6e4")).toBe("#99F6E4");
  for (const value of [
    undefined,
    "",
    "#abcd",
    "#ff00aa00",
    "bad",
    "constructor",
    "#zzzzzz",
    "var(--bad)",
  ]) {
    expect(normalizeChoiceHex(value)).toBeUndefined();
  }
});

it("picks black or white label ink by the choice color's contrast", () => {
  // Pastel presets read in black; a deep green reads in white.
  expect(choiceUsesDarkText("#93C5FD")).toBe(true);
  expect(choiceUsesDarkText("#FDE047")).toBe(true);
  expect(choiceUsesDarkText("#15803D")).toBe(false);
  expect(choiceUsesDarkText("#000000")).toBe(false);
});
