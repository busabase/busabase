import { describe, expect, it } from "vitest";
import { workflowAgentName } from "./schedule-view";

describe("what an Agent step's agent is called", () => {
  const names = { "computer:c1:codex-acp": "Codex" };
  it.each([
    ["computer:c1:codex-acp", "Codex"],
    // A colleague's computer: its id says nothing to the person reading.
    ["computer:c2:codex-acp", "Agent"],
    ["claude-acp", "claude-acp"],
    ["", "Agent"],
  ])("%s is shown as %s", (slug, shown) => {
    expect(workflowAgentName(slug, names, "Agent")).toBe(shown);
  });
});
