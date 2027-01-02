import { describe, expect, it } from "vitest";
import { resolveAgentDistribution } from "./agent-distribution";

describe("resolveAgentDistribution", () => {
  it("resolves claude-acp to its pinned npx package", () => {
    expect(resolveAgentDistribution("claude-acp")).toEqual({
      command: "npx",
      args: ["-y", "@agentclientprotocol/claude-agent-acp@0.67.0"],
    });
  });

  it("resolves codex-acp to its pinned npx package", () => {
    expect(resolveAgentDistribution("codex-acp")).toEqual({
      command: "npx",
      args: ["-y", "@agentclientprotocol/codex-acp@2.17.0"],
    });
  });

  it("resolves codebuddy-code to the official CodeBuddy ACP package", () => {
    expect(resolveAgentDistribution("codebuddy-code")).toEqual({
      command: "npx",
      args: ["-y", "@tencent-ai/codebuddy-code@2.191.0", "--acp"],
    });
  });

  it("fails closed (returns null) for a slug not in the pinned registry", () => {
    expect(resolveAgentDistribution("totally-made-up-slug")).toBeNull();
  });

  it("resolves antigravity to its pathBinary command, not npx", () => {
    expect(resolveAgentDistribution("antigravity")).toEqual({
      command: "agy",
      args: ["acp"],
    });
  });

  it("passes along the variables the registry sets, and runs Python agents through uvx", () => {
    expect(resolveAgentDistribution("auggie")).toMatchObject({
      command: "npx",
      env: { AUGMENT_DISABLE_AUTO_UPDATE: "1" },
    });
    expect(resolveAgentDistribution("minion-code")).toEqual({
      command: "uvx",
      args: ["minion-code@0.1.44", "acp"],
    });
  });
});
