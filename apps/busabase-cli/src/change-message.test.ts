import type { Command } from "commander";
import { describe, expect, it } from "vitest";
import { buildProgram } from "./run.js";

const messageOptions = (command: Command, path: string[] = []): [string, string][] => [
  ...command.options
    .filter((option) => option.long === "--message")
    .map((option): [string, string] => [path.join(" "), option.description]),
  ...command.commands.flatMap((child) => messageOptions(child, [...path, child.name()])),
];

describe("--message on a command that proposes a change", () => {
  it.each(messageOptions(buildProgram()))("%s says what to write", (_path, description) => {
    // A new thing has its own rule: say why it is being made.
    expect(description).toMatch(/No ids, batch numbers or internal codes|Why this is being made/);
  });
});
