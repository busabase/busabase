import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyError, isExpiredAgentKey } from "./errors.js";
import {
  type KeyExpiryObservation,
  observeKeyExpiry,
  takeKeyExpiryNotice,
} from "./key-expiry-notice.js";
import { explainError } from "./run.js";

const BASE = "https://busabase.com";
const inDays = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

describe("Agent key expiry notice", () => {
  let dir = "";
  const saved = process.env.BUSABASE_UPDATE_CACHE_DIR;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "busabase-key-expiry-"));
    process.env.BUSABASE_UPDATE_CACHE_DIR = dir;
  });
  afterEach(async () => {
    if (saved === undefined) delete process.env.BUSABASE_UPDATE_CACHE_DIR;
    else process.env.BUSABASE_UPDATE_CACHE_DIR = saved;
    await rm(dir, { recursive: true, force: true });
  });

  it("learns the date from any response and returns that response untouched", async () => {
    const observed: KeyExpiryObservation = {};
    const at = inDays(5);
    const answer = new Response("{}", { headers: { "x-busabase-key-expires-at": at } });
    const wrapped = observeKeyExpiry((async () => answer) as typeof fetch, observed);
    expect(await wrapped(BASE)).toBe(answer);
    expect(observed.expiresAt).toBe(at);
  });

  it("says it once a day per server, with the page to open", async () => {
    const observed = { expiresAt: inDays(4.5) };
    const notice = await takeKeyExpiryNotice(observed, BASE);
    expect(notice).toContain("expires in 5 days");
    expect(notice).toContain(`${BASE}/dashboard?settings=account&tab=api-keys`);
    expect(await takeKeyExpiryNotice(observed, BASE)).toBeNull();
    expect(await takeKeyExpiryNotice(observed, "https://other.example")).toContain("5 days");
  });

  it("stays quiet without a date, with a broken one, or after the end", async () => {
    expect(await takeKeyExpiryNotice({}, BASE)).toBeNull();
    expect(await takeKeyExpiryNotice({ expiresAt: "soon" }, BASE)).toBeNull();
    expect(await takeKeyExpiryNotice({ expiresAt: inDays(-1) }, BASE)).toBeNull();
  });

  it("explains an expired key with the server's own way back, not with a new login", () => {
    const message = `This Agent key expired on 2027-01-02. Ask the user to open ${BASE}/x and click Extend.`;
    const expired = Object.assign(new Error(message), {
      status: 401,
      code: "UNAUTHORIZED",
      data: { reason: "agent_key_expired" },
    });
    const wrong = Object.assign(new Error("Invalid Agent key"), { status: 401 });
    expect(isExpiredAgentKey(expired)).toBe(true);
    expect(isExpiredAgentKey(new Error(`HTTP 401 Unauthorized: ${message}`))).toBe(true);
    expect(isExpiredAgentKey(wrong)).toBe(false);
    const config = { baseUrl: BASE, apiKey: "sk_x" } as Parameters<typeof explainError>[1];
    expect(explainError(expired, config, classifyError(expired))).toContain("click Extend");
    expect(explainError(wrong, config, classifyError(wrong))).toContain("busabase-cli login");
    expect(classifyError(expired).exitCode).toBe(classifyError(wrong).exitCode);
  });
});
