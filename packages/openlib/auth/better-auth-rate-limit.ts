import "server-only";

export interface BetterAuthRateLimitValue {
  key: string;
  count: number;
  lastRequest: number;
}

export interface BetterAuthRateLimitStorage {
  get(key: string): Promise<BetterAuthRateLimitValue | null>;
  set(key: string, value: BetterAuthRateLimitValue, update?: boolean): Promise<void>;
  consume(
    key: string,
    rule: { window: number; max: number },
  ): Promise<{ allowed: boolean; retryAfter: number | null }>;
  delete(key: string): Promise<void>;
}

interface RedisCommandClient {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    options?: { EX?: number; NX?: boolean; KEEPTTL?: boolean },
  ): Promise<unknown>;
  del(key: string): Promise<number>;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
  connect(): Promise<unknown>;
  destroy(): void;
  on(event: "error" | "end", listener: (...args: unknown[]) => void): unknown;
}

export interface BetterAuthRateLimitConfig {
  enabled: boolean;
  window: number;
  max: number;
  storage: "memory";
  customStorage?: BetterAuthRateLimitStorage;
  customRules: Record<string, { window: number; max: number }>;
}

interface RedisStorageOptions {
  appName: string;
  redisUrl?: string;
  defaultWindow?: number;
  getClient?: () => Promise<RedisCommandClient>;
}

interface RateLimitConfigOptions {
  appName: string;
  changeEmail?: boolean;
  env?: Record<string, string | undefined>;
  getClient?: () => Promise<RedisCommandClient>;
}

const globalRegistry = globalThis as typeof globalThis & {
  __betterAuthRateLimitRedisConnections?: Map<string, Promise<RedisCommandClient>>;
};

if (!globalRegistry.__betterAuthRateLimitRedisConnections) {
  globalRegistry.__betterAuthRateLimitRedisConnections = new Map();
}
const connections = globalRegistry.__betterAuthRateLimitRedisConnections;

const isRedisUrl = (value: string | undefined): value is string =>
  /^(redis|rediss):\/\//.test(value?.trim() ?? "");

const normalizeNamespace = (value: string): string => {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9:_-]+/g, "-");
  if (!normalized) throw new Error("Better Auth rate limiting requires a non-empty appName");
  return normalized;
};

const positiveInteger = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const connectRedis = (url: string): Promise<RedisCommandClient> => {
  const existing = connections.get(url);
  if (existing) return existing;

  let connection: Promise<RedisCommandClient>;
  connection = import("redis")
    .then(async ({ createClient }) => {
      const client = createClient({
        url,
        disableOfflineQueue: true,
        socket: {
          connectTimeout: positiveInteger(process.env.BETTER_AUTH_REDIS_CONNECT_TIMEOUT_MS, 1_500),
          // A dropped connection must self-heal — `reconnectStrategy: false` left this
          // client permanently dead after a single blip until the process restarted,
          // which meant every request on that replica kept failing `consume()` (see
          // the fail-open note below) until a redeploy. Same backoff shape as
          // `openlib/cache/redis-client.ts`.
          reconnectStrategy: (retries: number) => Math.min(retries * 100, 3_000),
        },
      }) as unknown as RedisCommandClient;
      client.on("error", (error: unknown) => {
        console.warn("[Better Auth Rate Limit] Redis connection error:", error);
      });
      client.on("end", () => {
        if (connections.get(url) === connection) connections.delete(url);
      });
      try {
        await client.connect();
      } catch (error) {
        try {
          client.destroy();
        } catch {
          // Keep the original connection failure as the actionable cause.
        }
        throw error;
      }
      return client;
    })
    .catch((cause) => {
      if (connections.get(url) === connection) connections.delete(url);
      throw new Error("Better Auth Redis rate-limit storage is unavailable", { cause });
    });
  connections.set(url, connection);
  return connection;
};

/**
 * Last-resort limiter used when Redis is unavailable.
 *
 * Failing open is the right call for *availability* — a Redis blip must not lock
 * every signed-in user out — but failing open to "unlimited" also hands an
 * attacker an unbounded budget for exactly as long as the outage lasts, which is
 * the window they would choose to attack in. So the fallback is not "allow": it
 * is a per-process counter with the same window/max rule. Limits become
 * per-replica instead of global (weaker), but brute-force protection does not
 * disappear.
 */
const MAX_LOCAL_ENTRIES = 10_000;

export const createLocalFallbackLimiter = (maxEntries = MAX_LOCAL_ENTRIES) => {
  // Map iteration is insertion order, so the first entry is always the oldest.
  const counters = new Map<string, { count: number; resetAt: number; max: number }>();

  /**
   * Make room for one more key without ever forgetting a key that is currently
   * over its limit.
   *
   * The previous bound was `counters.clear()` at 10k entries — so 10k junk keys
   * during an outage reset every attacker's counter at once. Evicting "the
   * oldest" instead is not enough on its own: the attacker controls which keys
   * are new, so a flood can still push the victim's key out. Blocked keys are
   * therefore never evicted; only expired or still-under-limit keys are. If
   * every slot is a blocked key, the new key is refused rather than admitted —
   * fail closed, the same direction as the rest of this limiter.
   */
  const makeRoom = (now: number): boolean => {
    for (const [key, entry] of counters) {
      if (entry.resetAt <= now) counters.delete(key);
    }
    if (counters.size < maxEntries) return true;
    for (const [key, entry] of counters) {
      if (entry.count < entry.max) {
        counters.delete(key);
        return true;
      }
    }
    return false;
  };

  return {
    consume: (key: string, rule: { window: number; max: number }) => {
      const now = Date.now();
      const entry = counters.get(key);
      if (!entry || entry.resetAt <= now) {
        if (entry) counters.delete(key);
        if (counters.size >= maxEntries && !makeRoom(now)) {
          return { allowed: false, retryAfter: rule.window };
        }
        counters.set(key, { count: 1, resetAt: now + rule.window * 1000, max: rule.max });
        return { allowed: true, retryAfter: null as number | null };
      }
      if (entry.count >= rule.max) {
        return { allowed: false, retryAfter: Math.max(Math.ceil((entry.resetAt - now) / 1000), 1) };
      }
      entry.count += 1;
      return { allowed: true, retryAfter: null as number | null };
    },
  };
};

const CONSUME_SCRIPT = `
local raw = redis.call("GET", KEYS[1])
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local max = tonumber(ARGV[3])

if not raw then
  local value = cjson.encode({ key = ARGV[4], count = 1, lastRequest = now })
  redis.call("SET", KEYS[1], value, "EX", window)
  return { 1, window }
end

local value = cjson.decode(raw)
local count = tonumber(value.count) or 0
local ttl = redis.call("TTL", KEYS[1])
if ttl < 1 then ttl = 1 end

if count >= max then
  return { 0, ttl }
end

value.count = count + 1
redis.call("SET", KEYS[1], cjson.encode(value), "KEEPTTL")
return { 1, ttl }
`;

const UPDATE_SCRIPT = `
if ARGV[2] == "1" and redis.call("EXISTS", KEYS[1]) == 1 then
  redis.call("SET", KEYS[1], ARGV[1], "KEEPTTL")
else
  redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[3])
end
return 1
`;

export function createBetterAuthRedisRateLimitStorage(
  options: RedisStorageOptions,
): BetterAuthRateLimitStorage | undefined {
  const redisUrl = options.redisUrl?.trim();
  if (!isRedisUrl(redisUrl) && !options.getClient) return undefined;

  const namespace = normalizeNamespace(options.appName);
  const defaultWindow = options.defaultWindow ?? 60;
  const clientFor = options.getClient ?? (() => connectRedis(redisUrl as string));
  const namespacedKey = (key: string) => `better-auth:${namespace}:rate-limit:${key}`;
  const commandTimeoutMs = positiveInteger(process.env.BETTER_AUTH_REDIS_COMMAND_TIMEOUT_MS, 1_000);
  const fallbackLimiter = createLocalFallbackLimiter();
  let lastFallbackWarningAt = 0;

  // better-auth's `onRequestRateLimit` calls `storage.consume()` with no try/catch
  // of its own — an exception here isn't "deny this request", it's "crash this
  // Better Auth request", including plain `getSession()` reads. A rate limiter is
  // an abuse guard, not the thing authentication should depend on for its own
  // liveness: fail OPEN (log + let the request through) on Redis errors rather than
  // fail closed, or a Redis blip locks every real, already-authenticated user out
  // app-wide until the connection recovers.
  //
  // A Redis that accepts the connection but never answers throws nothing, so the
  // command needs its own deadline for failing open to apply at all.
  // `fallback` is a thunk: it must only run when Redis actually failed. Passing
  // a value would evaluate it on every request, so the local limiter would count
  // healthy traffic too and fill up before the outage it exists for.
  const run = async <T>(
    operation: (client: RedisCommandClient) => Promise<T>,
    fallback: () => T,
  ): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        clientFor().then(operation),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Redis did not respond within ${commandTimeoutMs}ms`)),
            commandTimeoutMs,
          );
        }),
      ]);
    } catch (cause) {
      const now = Date.now();
      // Throttle the log: an outage would otherwise write one warning per request
      // to every replica, which is its own denial of service on the log sink.
      if (now - lastFallbackWarningAt > 60_000) {
        lastFallbackWarningAt = now;
        console.warn(
          `[Better Auth Rate Limit] Redis storage failed for ${namespace}; using the per-process fallback limiter:`,
          cause,
        );
      }
      return fallback();
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    get: (key) =>
      run(
        async (client) => {
          const raw = await client.get(namespacedKey(key));
          if (!raw) return null;
          const parsed = JSON.parse(raw) as Partial<BetterAuthRateLimitValue>;
          if (!Number.isFinite(parsed.count) || !Number.isFinite(parsed.lastRequest)) {
            throw new Error("Invalid Better Auth rate-limit value in Redis");
          }
          return {
            key,
            count: Number(parsed.count),
            lastRequest: Number(parsed.lastRequest),
          };
        },
        () => null,
      ),
    set: (key, value, update = false) =>
      run(
        async (client) => {
          await client.eval(UPDATE_SCRIPT, {
            keys: [namespacedKey(key)],
            arguments: [
              JSON.stringify({ ...value, key }),
              update ? "1" : "0",
              String(defaultWindow),
            ],
          });
        },
        () => undefined,
      ),
    consume: (key, rule) =>
      run(
        async (client) => {
          const result = await client.eval(CONSUME_SCRIPT, {
            keys: [namespacedKey(key)],
            arguments: [String(Date.now()), String(rule.window), String(rule.max), key],
          });
          if (!Array.isArray(result) || result.length < 2) {
            throw new Error("Invalid Better Auth rate-limit response from Redis");
          }
          const allowed = Number(result[0]) === 1;
          return {
            allowed,
            retryAfter: allowed ? null : Math.max(Number(result[1]) || 1, 1),
          };
        },
        // Degraded, not disabled: the same rule is enforced locally.
        () => fallbackLimiter.consume(key, rule),
      ),
    delete: (key) =>
      run(
        async (client) => void (await client.del(namespacedKey(key))),
        () => undefined,
      ),
  };
}

export function getBetterAuthRateLimitConfig(
  options: RateLimitConfigOptions,
): BetterAuthRateLimitConfig {
  const env = options.env ?? process.env;
  const window = positiveInteger(env.BETTER_AUTH_RATE_LIMIT_WINDOW_SECONDS, 60);
  const max = positiveInteger(env.BETTER_AUTH_RATE_LIMIT_MAX, 100);
  const rule = (prefix: string, fallbackWindow: number, fallbackMax: number) => ({
    window: positiveInteger(env[`${prefix}_WINDOW_SECONDS`], fallbackWindow),
    max: positiveInteger(env[`${prefix}_MAX`], fallbackMax),
  });
  const customStorage = createBetterAuthRedisRateLimitStorage({
    appName: options.appName,
    redisUrl: env.REDIS_URL,
    defaultWindow: window,
    getClient: options.getClient,
  });

  return {
    enabled: env.BETTER_AUTH_RATE_LIMIT_ENABLED?.trim().toLowerCase() !== "false",
    window,
    max,
    storage: "memory",
    ...(customStorage ? { customStorage } : {}),
    customRules: {
      "/sign-in/email": rule("BETTER_AUTH_RATE_LIMIT_SIGN_IN", 60, 5),
      // Only sends the browser to the company's own page, so there is nothing to guess, and
      // a whole office shares one address on Monday morning. Better Auth's default for
      // `/sign-in/*` is 3 per 10 seconds.
      "/sign-in/sso": rule("BETTER_AUTH_RATE_LIMIT_SSO", 60, 100),
      "/sign-up/email": rule("BETTER_AUTH_RATE_LIMIT_SIGN_UP", 300, 5),
      "/request-password-reset": rule("BETTER_AUTH_RATE_LIMIT_PASSWORD_RESET", 300, 3),
      "/send-verification-email": rule("BETTER_AUTH_RATE_LIMIT_VERIFICATION", 60, 1),
      ...(options.changeEmail
        ? { "/change-email": rule("BETTER_AUTH_RATE_LIMIT_CHANGE_EMAIL", 3600, 10) }
        : {}),
      "/sign-in/wechat-miniapp": rule("BETTER_AUTH_RATE_LIMIT_WECHAT_MINIAPP", 60, 5),
    },
  };
}

export async function closeBetterAuthRedisRateLimitConnections(): Promise<number> {
  const active = [...connections.values()];
  connections.clear();
  await Promise.allSettled(
    active.map(async (connection) => {
      try {
        (await connection).destroy();
      } catch {
        // Failed connections have already been removed and need no cleanup.
      }
    }),
  );
  return active.length;
}
