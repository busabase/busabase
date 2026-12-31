/**
 * A name can answer with a public address when it is checked and a private one
 * when the request is made (DNS rebinding). `dns.lookup` is what the socket
 * uses and `dns/promises` what the check uses, so each is answered separately
 * here; the server and the connection are real.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const answers = vi.hoisted(() => ({ check: "93.184.216.34", socket: "127.0.0.1" }));
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: answers.check, family: 4 }],
}));
vi.mock("node:dns", () => {
  const lookup = (
    _host: string,
    _options: unknown,
    callback: (error: null, addresses: { address: string; family: number }[]) => void,
  ) => callback(null, [{ address: answers.socket, family: 4 }]);
  return { default: { lookup }, lookup };
});

import { runFunction } from "../src/domains/webhook/logic/sandbox";
import { fetchWithSsrfGuard, publicOnlyLookup } from "../src/domains/webhook/logic/ssrf-guard";
import { sendWorkflowWebhook } from "../src/domains/workflow/logic/webhook-step";

let server: Server;
let port = 0;
let hits = 0;

beforeAll(async () => {
  server = createServer((_req, res) => {
    hits += 1;
    res.end("internal data");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
beforeEach(() => {
  hits = 0;
});

describe("a name that changes its answer after the check", () => {
  it("does not get the request to the private address", async () => {
    const url = `http://rebind.example:${port}/`;
    expect(await fetchWithSsrfGuard(url, {})).toEqual({
      blocked: true,
      reason: "host resolves to a private/internal address (127.0.0.1)",
    });

    const code = await runFunction(`return (await fetch("${url}")).status;`, {}, 5000);
    expect(code.error).toContain("SSRF protection");

    const step = await sendWorkflowWebhook({
      method: "POST",
      url,
      timeoutMs: 2_000,
      body: {} as never,
      headers: [],
      signingSecret: null,
    });
    expect(step).toMatchObject({ ok: false, status: null });
    expect(step).toHaveProperty("message", expect.stringContaining("Blocked:"));
    expect(hits).toBe(0);
  });

  it("still lets the deployment's own API resolve to a private address", async () => {
    const origin = `http://cloud.example:${port}`;
    const result = await fetchWithSsrfGuard(
      `${origin}/api/v1/records`,
      { signal: AbortSignal.timeout(300) },
      { trustedApiOrigins: [origin] },
    ).catch((error: unknown) => error);
    // Not refused by the guard; whether the made-up name connects is beside the point.
    expect(result).not.toMatchObject({ blocked: true });
  });

  it("hands the socket a public address as it was resolved", async () => {
    answers.socket = "93.184.216.34";
    const one = await new Promise((resolve) =>
      publicOnlyLookup("example.com", {}, (...args) => resolve(args)),
    );
    expect(one).toEqual([null, "93.184.216.34", 4]);
    const all = await new Promise((resolve) =>
      publicOnlyLookup("example.com", { all: true }, (...args) => resolve(args)),
    );
    expect(all).toEqual([null, [{ address: "93.184.216.34", family: 4 }]]);
    answers.socket = "127.0.0.1";
  });
});
