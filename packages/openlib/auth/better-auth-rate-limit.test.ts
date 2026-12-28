import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  createBetterAuthRedisRateLimitStorage,
  createLocalFallbackLimiter,
  getBetterAuthRateLimitConfig,
} from "./better-auth-rate-limit";

describe("getBetterAuthRateLimitConfig", () => {
  it("uses local memory when REDIS_URL is absent or points at LMDB", () => {
    expect(getBetterAuthRateLimitConfig({ appName: "example", env: {} })).toMatchObject({
      enabled: true,
      window: 60,
      max: 100,
      storage: "memory",
    });
    expect(
      getBetterAuthRateLimitConfig({
        appName: "example",
        env: { REDIS_URL: "lmdb://./.data/cache" },
      }).customStorage,
    ).toBeUndefined();
  });

  it("applies secure endpoint defaults and numeric environment overrides", () => {
    const config = getBetterAuthRateLimitConfig({
      appName: "example",
      env: {
        BETTER_AUTH_RATE_LIMIT_MAX: "250",
        BETTER_AUTH_RATE_LIMIT_SIGN_IN_MAX: "7",
      },
    });

    expect(config.max).toBe(250);
    expect(config.customRules["/sign-in/email"]).toEqual({ window: 60, max: 7 });
    expect(config.customRules["/sign-in/sso"]).toEqual({ window: 60, max: 100 });
    expect(config.customRules["/sign-up/email"]).toEqual({ window: 300, max: 5 });
    expect(config.customRules["/request-password-reset"]).toEqual({ window: 300, max: 3 });
    expect(config.customRules["/send-verification-email"]).toEqual({ window: 60, max: 1 });
    expect(config.customRules["/change-email"]).toBeUndefined();
    expect(
      getBetterAuthRateLimitConfig({ appName: "example-cloud", env: {}, changeEmail: true })
        .customRules["/change-email"],
    ).toEqual({ window: 3600, max: 10 });
    expect(
      getBetterAuthRateLimitConfig({
        appName: "example-cloud",
        changeEmail: true,
        env: {
          BETTER_AUTH_RATE_LIMIT_CHANGE_EMAIL_WINDOW_SECONDS: "120",
          BETTER_AUTH_RATE_LIMIT_CHANGE_EMAIL_MAX: "4",
        },
      }).customRules["/change-email"],
    ).toEqual({ window: 120, max: 4 });
  });
});

describe("Redis rate-limit storage", () => {
  const client = {
    get: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
    eval: vi.fn(),
    connect: vi.fn(),
    destroy: vi.fn(),
    on: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fails open when a connected Redis never answers", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      client.eval.mockReturnValue(new Promise(() => {}));
      const storage = createBetterAuthRedisRateLimitStorage({
        appName: "buda",
        getClient: async () => client,
      });
      const consumed = storage?.consume("key", { window: 60, max: 5 });
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(consumed).resolves.toEqual({ allowed: true, retryAfter: null });
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("namespaces every operation by app", async () => {
    client.get.mockResolvedValue(null);
    client.eval.mockResolvedValue([1, 60]);
    client.del.mockResolvedValue(1);
    const storage = createBetterAuthRedisRateLimitStorage({
      appName: "Example Cloud",
      getClient: async () => client as never,
    });

    await storage?.get("127.0.0.1:/sign-in/email");
    await storage?.set("127.0.0.1:/sign-in/email", {
      key: "127.0.0.1:/sign-in/email",
      count: 1,
      lastRequest: 1,
    });
    await storage?.consume("127.0.0.1:/sign-in/email", { window: 60, max: 5 });
    await storage?.delete("127.0.0.1:/sign-in/email");

    const expected = "better-auth:example-cloud:rate-limit:127.0.0.1:/sign-in/email";
    expect(client.get).toHaveBeenCalledWith(expected);
    expect(client.eval).toHaveBeenNthCalledWith(
      1,
      expect.any(String),
      expect.objectContaining({ keys: [expected] }),
    );
    expect(client.eval).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      expect.objectContaining({ keys: [expected] }),
    );
    expect(client.del).toHaveBeenCalledWith(expected);
  });

  it("keeps rate limiting per-process when Redis rejects a command, instead of taking down auth", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    client.eval.mockRejectedValue(new Error("Redis unavailable"));
    const storage = createBetterAuthRedisRateLimitStorage({
      appName: "example",
      getClient: async () => client as never,
    });

    // better-auth's rate-limit hook has no try/catch of its own around `consume()`,
    // so a throw here would crash every Better Auth request (including getSession)
    // on a Redis blip. It must resolve, never reject.
    //
    // But "resolve" must not mean "allow anything": an outage is the window an
    // attacker picks, so the fallback enforces the same window/max locally. Limits
    // become per-replica instead of global — weaker, not absent.
    const rule = { window: 60, max: 5 };
    await expect(storage?.consume("redis-down-key", rule)).resolves.toEqual({
      allowed: true,
      retryAfter: null,
    });
    for (let attempt = 1; attempt < rule.max; attempt += 1) {
      await expect(storage?.consume("redis-down-key", rule)).resolves.toMatchObject({
        allowed: true,
      });
    }
    const denied = await storage?.consume("redis-down-key", rule);
    expect(denied?.allowed).toBe(false);
    expect(denied?.retryAfter).toBeGreaterThan(0);

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("Redis storage failed for example"),
      expect.any(Error),
    );
    warn.mockRestore();
  });

  it("logs a Redis outage once per window instead of once per request", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    client.eval.mockRejectedValue(new Error("Redis unavailable"));
    const storage = createBetterAuthRedisRateLimitStorage({
      appName: "example",
      getClient: async () => client as never,
    });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await storage?.consume(`flood-${attempt}`, { window: 60, max: 5 });
    }

    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("namespaces every operation by app", async () => {
    client.get.mockResolvedValue(null);
    client.eval.mockResolvedValue([1, 60]);
    client.del.mockResolvedValue(1);
    const storage = createBetterAuthRedisRateLimitStorage({
      appName: "Example Cloud",
      getClient: async () => client as never,
    });

    await storage?.get("127.0.0.1:/sign-in/email");
    await storage?.set("127.0.0.1:/sign-in/email", {
      key: "127.0.0.1:/sign-in/email",
      count: 1,
      lastRequest: 1,
    });
    await storage?.consume("127.0.0.1:/sign-in/email", { window: 60, max: 5 });
    await storage?.delete("127.0.0.1:/sign-in/email");

    const expected = "better-auth:example-cloud:rate-limit:127.0.0.1:/sign-in/email";
    expect(client.get).toHaveBeenCalledWith(expected);
    expect(client.eval).toHaveBeenNthCalledWith(
      1,
      expect.any(String),
      expect.objectContaining({ keys: [expected] }),
    );
    expect(client.eval).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      expect.objectContaining({ keys: [expected] }),
    );
    expect(client.del).toHaveBeenCalledWith(expected);
  });
});

describe("local fallback limiter (Redis outage)", () => {
  const rule = { window: 60, max: 3 };
  const exhaust = (limiter: ReturnType<typeof createLocalFallbackLimiter>, key: string) => {
    for (let i = 0; i < rule.max; i += 1) limiter.consume(key, rule);
  };

  // Review finding: at the cap the map used to be cleared, so a flood of junk
  // keys reset every attacker's counter at once.
  it("keeps a blocked key blocked through a flood of new keys", () => {
    const limiter = createLocalFallbackLimiter(50);
    exhaust(limiter, "victim@example.com");
    expect(limiter.consume("victim@example.com", rule).allowed).toBe(false);

    for (let i = 0; i < 500; i += 1) limiter.consume(`junk-${i}`, rule);

    expect(limiter.consume("victim@example.com", rule).allowed).toBe(false);
  });

  it("refuses new keys rather than forgetting blocked ones when full of them", () => {
    const limiter = createLocalFallbackLimiter(5);
    for (let i = 0; i < 5; i += 1) exhaust(limiter, `blocked-${i}`);

    expect(limiter.consume("newcomer", rule).allowed).toBe(false);
    for (let i = 0; i < 5; i += 1) {
      expect(limiter.consume(`blocked-${i}`, rule).allowed).toBe(false);
    }
  });

  it("makes room by evicting a key that is still under its limit", () => {
    const limiter = createLocalFallbackLimiter(2);
    limiter.consume("light", rule);
    exhaust(limiter, "heavy");

    expect(limiter.consume("third", rule).allowed).toBe(true);
    expect(limiter.consume("heavy", rule).allowed).toBe(false);
  });
});

describe("fallback evaluation", () => {
  it("does not count requests locally while Redis is healthy", async () => {
    const client = {
      get: vi.fn(),
      set: vi.fn(),
      del: vi.fn(),
      eval: vi.fn().mockResolvedValue([1, 60]),
      connect: vi.fn(),
      destroy: vi.fn(),
      on: vi.fn(),
    };
    const storage = createBetterAuthRedisRateLimitStorage({
      appName: "buda",
      getClient: async () => client as never,
    });
    const rule = { window: 60, max: 2 };
    for (let i = 0; i < 5; i += 1) await storage?.consume("k", rule);

    // Redis now fails: the local limiter must start from zero, not from the 5
    // healthy calls above (which an eager fallback would already have counted).
    client.eval.mockRejectedValue(new Error("redis down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(storage?.consume("k", rule)).resolves.toMatchObject({ allowed: true });
    } finally {
      warn.mockRestore();
    }
  });
});
