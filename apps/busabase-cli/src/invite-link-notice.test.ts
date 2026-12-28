import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { inviteLinkNotice } from "./invite-link-notice";
import { buildProgram, runCli } from "./run";

const open = {
  id: "ivl_1",
  role: "member",
  requiresApproval: false,
  expiresAt: null,
  maxUses: null,
};

describe("inviteLinkNotice", () => {
  it("names every way the default link is open, and how to undo it", () => {
    const notice = inviteLinkNotice(open);
    expect(notice).toContain("as member, without approval");
    expect(notice).toContain("never expires");
    expect(notice).toContain("no limit on uses");
    expect(notice).toContain("revoke-invite-link --invite-link-id ivl_1");
  });

  it("mentions only what is true of a limited link", () => {
    const notice = inviteLinkNotice({ ...open, expiresAt: "2027-01-01T00:00:00Z", maxUses: 5 });
    expect(notice).toContain("without approval");
    expect(notice).not.toMatch(/never expires|no limit/);
  });

  it("stays silent when someone approves each person", () => {
    expect(inviteLinkNotice({ ...open, requiresApproval: true })).toBeNull();
  });

  it("recommends commands and flags that exist", () => {
    const members = buildProgram().commands.find((c) => c.name() === "members");
    const flags = (name: string) =>
      members?.commands.find((c) => c.name() === name)?.options.map((option) => option.long);
    expect(flags("create-invite-link")).toEqual(
      expect.arrayContaining(["--requires-approval", "--expires-at", "--max-uses"]),
    );
    expect(flags("revoke-invite-link")).toContain("--invite-link-id");
  });

  it("is printed beside the link, not inside the JSON", async () => {
    const server = createServer((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(open));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const args = ["--base-url", base, "--api-key", "k", "--space-id", "s", "--output", "json"];
      expect(await runCli([...args, "members", "create-invite-link"])).toBe(0);
      expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toEqual(open);
      expect(stderr.mock.calls.flat().join("\n")).toContain("without approval");
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
      server.close();
    }
  });
});
