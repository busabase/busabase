import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import spawn from "cross-spawn";
import { describe, expect, it, vi } from "vitest";
import { detectAgent, detectAllKnownAgents, KNOWN_AGENT_SLUGS } from "./detect";

describe("detectAgent", () => {
  it("detects a command on PATH, including a Windows npm command shim", () => {
    const dir = mkdtempSync(join(tmpdir(), "acprouter-detect-"));
    const originalPath = process.env.PATH;
    const probe = vi.spyOn(spawn, "sync");
    try {
      const windows = process.platform === "win32";
      writeFileSync(
        join(dir, windows ? "codex.cmd" : "codex"),
        windows ? "@echo codex-test-1\r\n" : "#!/bin/sh\necho codex-test-1\n",
        { mode: 0o755 },
      );
      process.env.PATH = `${dir}${delimiter}${originalPath ?? ""}`;
      expect(detectAgent("codex-acp")).toMatchObject({
        installed: true,
        version: "codex-test-1",
        reason: null,
      });
      expect(probe).toHaveBeenCalledWith(
        "codex",
        ["--version"],
        expect.objectContaining({ windowsHide: true, timeout: 5000 }),
      );
    } finally {
      probe.mockRestore();
      process.env.PATH = originalPath;
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("reports a specific reason for an unknown slug, not a crash", () => {
    const result = detectAgent("some-agent-nobody-registered");
    expect(result).toEqual({
      slug: "some-agent-nobody-registered",
      installed: false,
      version: null,
      reason: expect.stringContaining("not implemented"),
    });
  });

  it("reports a specific PATH-miss reason for a known slug whose binary genuinely isn't installed", () => {
    // This machine's CI/dev environment is not guaranteed to have `claude`
    // or `codex` on PATH — that IS the scenario task #6 exists to handle
    // gracefully, so assert on the shape rather than requiring either
    // outcome. If it happens to be installed here, the version case is
    // exercised instead; both paths matter.
    const result = detectAgent("claude-acp");
    expect(result.slug).toBe("claude-acp");
    if (result.installed) {
      expect(typeof result.version).toBe("string");
      expect(result.reason).toBeNull();
    } else {
      expect(result.version).toBeNull();
      expect(typeof result.reason).toBe("string");
      expect(result.reason?.length).toBeGreaterThan(0);
    }
  });

  it("recognizes CodeBuddy Code as a bridged agent", () => {
    const result = detectAgent("codebuddy-code");
    expect(result.slug).toBe("codebuddy-code");
    if (result.installed) {
      expect(typeof result.version).toBe("string");
      expect(result.reason).toBeNull();
    } else {
      expect(result.version).toBeNull();
      expect(typeof result.reason).toBe("string");
    }
  });

  it("never throws for any known slug, regardless of what's actually installed", () => {
    for (const slug of KNOWN_AGENT_SLUGS) {
      expect(() => detectAgent(slug)).not.toThrow();
    }
  });

  it("detectAllKnownAgents returns one result per known slug", () => {
    const results = detectAllKnownAgents();
    expect(results.map((r) => r.slug).sort()).toEqual([...KNOWN_AGENT_SLUGS].sort());
  });
});
