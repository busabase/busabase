import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface RouterHistoryCursor {
  v: 1;
  sessionId: string;
  generation: string;
  retainedFromSeq: number;
  throughSeq: number;
  afterSeq: number;
}
// Standalone Router has no auth secret by default. Its explicitly process-local
// fallback invalidates cursors on restart instead of silently replaying from zero.
const localSecret = randomBytes(32).toString("hex");
const key = () =>
  process.env.ACPROUTER_HISTORY_CURSOR_SECRET ?? process.env.BETTER_AUTH_SECRET ?? localSecret;
export function encodeRouterHistoryCursor(cursor: RouterHistoryCursor) {
  const body = Buffer.from(JSON.stringify(cursor)).toString("base64url");
  return `${body}.${createHmac("sha256", key()).update(body).digest("base64url")}`;
}
export function decodeRouterHistoryCursor(value: string): RouterHistoryCursor {
  try {
    if (value.length > 4096) throw new Error();
    const [body, signature, extra] = value.split(".");
    if (!body || !signature || extra) throw new Error();
    const expected = createHmac("sha256", key()).update(body).digest();
    const actual = Buffer.from(signature, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error();
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString()) as RouterHistoryCursor;
    if (
      parsed.v !== 1 ||
      typeof parsed.sessionId !== "string" ||
      typeof parsed.generation !== "string" ||
      ![parsed.retainedFromSeq, parsed.throughSeq, parsed.afterSeq].every(
        (x) => Number.isSafeInteger(x) && x >= 0,
      )
    )
      throw new Error();
    return parsed;
  } catch {
    throw new Error("HISTORY_CURSOR_INVALID: request a fresh recovery manifest.");
  }
}
