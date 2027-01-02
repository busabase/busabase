import { describe, expect, it } from "vitest";
import {
  agentTurnFailureData,
  classifyAgentTurnFailure,
  readAgentTurnFailure,
} from "./agent-turn-failure";

describe("agent turn failures", () => {
  it.each([
    [-32000, "Authentication required", "sign_in"],
    [-32000, "Authentication required: token expired", "sign_in"],
    [-32000, "agent busy", "failed"],
    [-32003, "You\u2019ve hit your usage limit. Try again at Dec 27th.", "usage_limit"],
    [-32603, "Rate limit reached for this model", "usage_limit"],
    [-32603, "Insufficient credits", "usage_limit"],
    [-32603, "Exceeded the context limit", "failed"],
    [-32603, "Internal error", "failed"],
  ])("sorts %i %s as %s", (code, message, expected) => {
    expect(classifyAgentTurnFailure({ code, message })).toBe(expected);
  });

  it("reads only a reason the bridge added", () => {
    expect(readAgentTurnFailure({ data: agentTurnFailureData("usage_limit") })).toBe("usage_limit");
    for (const error of [
      new Error("lost"),
      { data: null },
      { data: "x" },
      { data: { agentTurnFailure: "other" } },
      null,
    ])
      expect(readAgentTurnFailure(error)).toBeNull();
  });
});
