import { describe, expect, it } from "vitest";
import { startingPermissionMode } from "./agent-starting-mode";

const CLAUDE = [
  { value: "auto", name: "Auto" },
  { value: "default", name: "Manual" },
  { value: "acceptEdits", name: "Accept Edits" },
  { value: "plan", name: "Plan Mode" },
  { value: "dontAsk", name: "Don't Ask" },
  { value: "bypassPermissions", name: "Bypass Permissions" },
];
const CODEX = [
  { value: "read-only", name: "Read-only" },
  { value: "workspace-write", name: "Workspace access" },
  { value: "agent", name: "Auto review" },
  { value: "agent-full-access", name: "Full access" },
];
const GEMINI = [
  { value: "default", name: "Default" },
  { value: "autoEdit", name: "Auto Edit" },
  { value: "yolo", name: "YOLO" },
];
const CURSOR = [
  { value: "agent", name: "Agent" },
  { value: "plan", name: "Plan" },
  { value: "ask", name: "Ask" },
];
const at = (currentValue: string, options: { value: string; name: string }[]) => ({
  currentValue,
  options,
});
const own = { ownComputer: true };
const cloud = { ownComputer: false };

describe("the mode a new conversation starts in", () => {
  it("lets a cloud agent work without asking, as before", () => {
    expect(startingPermissionMode(at("default", CLAUDE), cloud)).toBe("bypassPermissions");
    expect(startingPermissionMode(at("agent", CODEX), cloud)).toBe("agent-full-access");
    expect(startingPermissionMode(at("bypassPermissions", CLAUDE), cloud)).toBeNull();
    expect(startingPermissionMode(at("plan", CLAUDE.slice(0, 4)), cloud)).toBeNull();
  });

  it.each([
    ["default", CLAUDE],
    ["plan", CLAUDE],
    ["dontAsk", CLAUDE],
    ["read-only", CODEX],
    ["workspace-write", CODEX],
    ["default", GEMINI],
    // Its normal mode; "Ask" there only answers questions.
    ["agent", CURSOR],
  ])("leaves %s alone on someone's own computer", (current, options) => {
    expect(startingPermissionMode(at(current, options), own)).toBeNull();
  });

  it.each([
    ["bypassPermissions", CLAUDE, "default"],
    ["auto", CLAUDE, "default"],
    ["acceptEdits", CLAUDE, "default"],
    ["agent", CODEX, "workspace-write"],
    ["agent-full-access", CODEX, "workspace-write"],
    ["yolo", GEMINI, "default"],
    ["autoEdit", GEMINI, "default"],
  ])("brings %s back to a mode that asks before it changes something", (current, options, asks) => {
    expect(startingPermissionMode(at(current, options), own)).toBe(asks);
  });

  it("settles for one that asks sometimes only when nothing would be asked at all", () => {
    const options = [
      { value: "yolo", name: "YOLO" },
      { value: "agent", name: "Agent" },
    ];
    expect(startingPermissionMode(at("yolo", options), own)).toBe("agent");
    expect(startingPermissionMode(at("agent", options), own)).toBeNull();
    const auto = [{ value: "auto", name: "Auto" }, options[1]];
    expect(startingPermissionMode(at("auto", auto), own)).toBeNull();
  });

  it("keeps the conversation's mode when the agent starts over from the computer's settings", () => {
    const reopen = (current: string, chosen?: string) =>
      startingPermissionMode(at(current, CLAUDE), { ...own, chosen });
    expect(reopen("bypassPermissions", "default")).toBe("default");
    expect(reopen("default", "bypassPermissions")).toBe("bypassPermissions");
    expect(reopen("plan", "plan")).toBeNull();
    // Nothing to go back to: the rule for a new conversation.
    expect(reopen("bypassPermissions", "gone")).toBe("default");
    expect(reopen("bypassPermissions")).toBe("default");
  });

  it("leaves the agent where it is when it has nothing that asks", () => {
    const options = [{ value: "yolo", name: "YOLO" }];
    expect(startingPermissionMode(at("yolo", options), own)).toBeNull();
    expect(startingPermissionMode(at("gone", options), own)).toBeNull();
  });
});
