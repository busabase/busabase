/**
 * An internal address must be refused however it is spelled. On 2026-12-31 a
 * workflow reached internal services by writing them as IPv6 literals:
 * `URL.hostname` keeps the brackets, `isIP("[::1]")` is 0, so the address was
 * looked up as a name, did not resolve, and passed.
 *
 * The listener here is real and on loopback, and nothing is stubbed: what
 * counts is that no request arrives, not what the error says.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runFunction } from "../src/domains/webhook/logic/sandbox";
import {
  checkUrlIsSafeToFetch,
  fetchWithSsrfGuard,
  isBlockedAddress,
} from "../src/domains/webhook/logic/ssrf-guard";
import { sendWorkflowWebhook } from "../src/domains/workflow/logic/webhook-step";

let server: Server;
let port = 0;
let hits: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    hits.push(`${req.headers.host}${req.url}`);
    res.end("internal data");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
beforeEach(() => {
  hits = [];
});

/** Spellings of 127.0.0.1 that a plain `fetch` does connect to. */
const LOOPBACK_SPELLINGS = [
  "[::ffff:127.0.0.1]",
  "[::ffff:7f00:1]",
  "[0:0:0:0:0:ffff:7f00:0001]",
  "2130706433",
  "0x7f000001",
  "127.1",
  "localhost.",
];

describe("internal addresses, however they are spelled", () => {
  it.each(LOOPBACK_SPELLINGS)("nothing reaches loopback written as %s", async (host) => {
    const url = `http://${host}:${port}/x`;
    // The spelling is a real way in: unguarded, it arrives.
    expect(await (await fetch(url)).text()).toBe("internal data");
    hits = [];

    expect((await fetchWithSsrfGuard(url, {})).blocked).toBe(true);

    const code = await runFunction(
      `return await (await fetch(${JSON.stringify(url)})).text();`,
      {},
      5000,
    );
    expect(code.error).toContain("SSRF protection");

    const step = await sendWorkflowWebhook({
      method: "GET",
      url,
      timeoutMs: 2_000,
      body: {} as never,
      headers: [],
      signingSecret: null,
    });
    expect(step).toMatchObject({ ok: false, status: null });

    expect(hits).toEqual([]);
  });

  it.each([
    "http://[::ffff:169.254.169.254]/latest/meta-data/", // AWS metadata, IPv4-mapped
    "http://[::169.254.169.254]/", // IPv4-compatible
    "http://[64:ff9b::169.254.169.254]/", // NAT64
    "http://[2002:a9fe:a9fe::1]/", // 6to4
    "http://[fd00:ec2::254]/latest/meta-data/", // AWS metadata over IPv6
    "http://[::]/",
    "http://[::1]/",
    "http://[fe80::1]/",
    "http://[::ffff:172.20.0.1]/",
    "http://100.100.100.200/latest/meta-data/", // Alibaba Cloud metadata
    "http://0.1.2.3/",
    "http://192.0.0.192/", // Oracle Cloud metadata
    "http://224.0.0.1/",
    "http://255.255.255.255/",
  ])("refuses %s", async (url) => {
    expect((await checkUrlIsSafeToFetch(url)).blocked).toBe(true);
  });

  it.each([
    "https://93.184.216.34/",
    "https://172.32.0.1/",
    "https://100.128.0.1/",
    "https://[2606:4700:4700::1111]/",
    "https://198.18.0.7/", // what a fake-IP proxy answers with
  ])("still allows %s", async (url) => {
    expect(await checkUrlIsSafeToFetch(url)).toEqual({ blocked: false });
  });

  it("treats what is not an IP address as blocked", () => {
    expect(isBlockedAddress("[::1]")).toBe(true);
    expect(isBlockedAddress("example.com")).toBe(true);
  });
});
