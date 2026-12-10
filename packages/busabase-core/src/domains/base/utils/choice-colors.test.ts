import { expect, it } from "vitest";
import { colorNewChoices } from "./choice-colors";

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
    { id: "new", name: "New", color: "emerald" },
    { id: "another", name: "Another", color: "amber" },
  ]);
  expect(choices[2]).toEqual({ id: "new", name: "New" });
});
