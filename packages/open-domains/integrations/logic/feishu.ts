/**
 * Feishu / Lark sign-in by scanning, in two device flows (RFC 8628) — nothing to
 * create in the developer console and no redirect URL:
 *
 * 1. App registration: the person confirms once and Feishu creates an app in
 *    their organisation, returning its id and secret. This is what the official
 *    SDK's `registerApp` does.
 *    https://open.feishu.cn/document/mcp_open_tools/integrating-agents-with-feishu/overview
 * 2. User authorization of that app: the person confirms a second time and we
 *    hold a token that acts as them. The official CLI (`larksuite/cli`) signs in
 *    this way.
 *
 * Server only (node:zlib). Callers pass their own `fetch`, so requests go
 * through the same network guard as every other integration.
 */

import { gzipSync } from "node:zlib";
import { FEISHU_ENDPOINTS, type FeishuBrand } from "../utils/feishu";

const REGISTRATION_PATH = "/oauth/v1/app/registration";
const DEVICE_AUTHORIZATION_PATH = "/oauth/v1/device_authorization";
const TOKEN_PATH = "/oauth/v3/token";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const REQUEST_TIMEOUT_MS = 20_000;

/**
 * Token endpoint codes after which only signing in again helps: the grant is
 * expired, used, revoked or foreign, or the app or the person can no longer use
 * it. https://open.feishu.cn/document/authentication-management/access-token/refresh-user-access-token
 */
const REAUTH_CODES = new Set([
  20002, 20008, 20009, 20010, 20024, 20026, 20037, 20048, 20064, 20066, 20068, 20069, 20073, 20074,
]);
/** The app itself is gone or unusable: signing in again with it cannot work. */
const DEAD_APP_CODES = new Set([20002, 20048, 20069]);

export class FeishuError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly kind: "reauthorization_required" | "temporarily_unavailable",
  ) {
    super(message);
    this.name = "FeishuError";
  }

  get appIsUnusable() {
    return this.code !== null && DEAD_APP_CODES.has(this.code);
  }
}

export interface FeishuApp {
  appId: string;
  appSecret: string;
  brand: FeishuBrand;
}

export interface FeishuDeviceCode {
  deviceCode: string;
  /** The page the person confirms on; also what a QR code should encode. */
  verificationUrl: string;
  intervalMs: number;
  expiresAt: Date;
}

export interface FeishuUserToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt: Date;
  scopes: string[];
}

export type FeishuPollFailure = "denied" | "expired" | "rejected";

export type FeishuRegistrationPoll =
  | { status: "pending"; slowDown: boolean }
  /** An international tenant: poll the Lark host from now on. */
  | { status: "switch_brand"; brand: FeishuBrand }
  | { status: "created"; app: FeishuApp }
  | { status: "failed"; failure: FeishuPollFailure };

export type FeishuAuthorizationPoll =
  | { status: "pending"; slowDown: boolean }
  | { status: "authorized"; token: FeishuUserToken }
  | { status: "failed"; failure: FeishuPollFailure };

type Body = Record<string, unknown>;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const seconds = (value: unknown, fallback: number) =>
  typeof value === "number" && value > 0 ? value : fallback;

/** These endpoints answer JSON on 4xx too (`authorization_pending` is a 400). */
async function postForm(
  fetchImpl: typeof fetch,
  url: string,
  fields: Record<string, string>,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: Body }> {
  let status: number;
  let body: unknown;
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(fields).toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    status = response.status;
    body = await response.json();
  } catch {
    throw new FeishuError("Feishu could not be reached.", null, "temporarily_unavailable");
  }
  if (!body || typeof body !== "object" || status >= 500) {
    throw new FeishuError("Feishu did not answer as expected.", null, "temporarily_unavailable");
  }
  return { status, body: body as Body };
}

/** The reason is Feishu's error name or code, never a field that could hold a credential. */
const refusal = (what: string, body: Body) => {
  const code = typeof body.code === "number" ? body.code : null;
  return new FeishuError(
    `Feishu refused to ${what}${code ? ` (${code})` : ""}: ${text(body.error) || "no reason given"}.`,
    code,
    code !== null && REAUTH_CODES.has(code)
      ? "reauthorization_required"
      : "temporarily_unavailable",
  );
};

const deviceCodeOf = (what: string, body: Body, extra: Record<string, string> = {}) => {
  const deviceCode = text(body.device_code);
  const address = text(body.verification_uri_complete) || text(body.verification_uri);
  if (!deviceCode || !address) throw refusal(what, body);
  const url = new URL(address);
  for (const [name, value] of Object.entries(extra)) url.searchParams.set(name, value);
  return {
    deviceCode,
    verificationUrl: url.toString(),
    intervalMs: seconds(body.interval, 5) * 1000,
    expiresAt: new Date(Date.now() + seconds(body.expires_in, 600) * 1000),
  } satisfies FeishuDeviceCode;
};

/**
 * Starts creating an app. `scopes` are pre-filled on the confirm page as user
 * permissions on the smallest template (no events, no extra bot permissions);
 * the encoding is the platform's: JSON, gzip, URL-safe base64.
 */
export async function beginFeishuAppRegistration(
  fetchImpl: typeof fetch,
  app: { name: string; description: string; scopes: readonly string[]; source: string },
): Promise<FeishuDeviceCode> {
  const { body } = await postForm(
    fetchImpl,
    `${FEISHU_ENDPOINTS.feishu.accounts}${REGISTRATION_PATH}`,
    {
      action: "begin",
      archetype: "PersonalAgent",
      auth_method: "client_secret",
      request_user_info: "open_id",
    },
  );
  const addons = gzipSync(
    Buffer.from(JSON.stringify({ preset: false, scopes: { user: app.scopes } }), "utf8"),
  ).toString("base64url");
  return deviceCodeOf("start creating the app", body, {
    from: "sdk",
    tp: "sdk",
    source: `node-sdk/${app.source}`,
    name: app.name,
    desc: app.description,
    addons,
    createOnly: "true",
  });
}

export async function pollFeishuAppRegistration(
  fetchImpl: typeof fetch,
  input: { deviceCode: string; brand: FeishuBrand },
): Promise<FeishuRegistrationPoll> {
  const { body } = await postForm(
    fetchImpl,
    `${FEISHU_ENDPOINTS[input.brand].accounts}${REGISTRATION_PATH}`,
    { action: "poll", device_code: input.deviceCode },
  );
  const tenantBrand = (body.user_info as Body | undefined)?.tenant_brand;
  if (tenantBrand === "lark" && input.brand !== "lark") {
    return { status: "switch_brand", brand: "lark" };
  }
  const appId = text(body.client_id);
  const appSecret = text(body.client_secret);
  if (appId && appSecret) {
    return { status: "created", app: { appId, appSecret, brand: input.brand } };
  }
  return pendingOrFailed(body);
}

const pendingOrFailed = (
  body: Body,
): { status: "pending"; slowDown: boolean } | { status: "failed"; failure: FeishuPollFailure } => {
  const error = text(body.error);
  if (!error || error === "authorization_pending") return { status: "pending", slowDown: false };
  if (error === "slow_down") return { status: "pending", slowDown: true };
  if (error === "access_denied") return { status: "failed", failure: "denied" };
  if (error === "expired_token" || error === "invalid_grant") {
    return { status: "failed", failure: "expired" };
  }
  return { status: "failed", failure: "rejected" };
};

export async function startFeishuUserAuthorization(
  fetchImpl: typeof fetch,
  app: FeishuApp,
  scopes: readonly string[],
): Promise<FeishuDeviceCode> {
  const basic = Buffer.from(`${app.appId}:${app.appSecret}`).toString("base64");
  const { body } = await postForm(
    fetchImpl,
    `${FEISHU_ENDPOINTS[app.brand].accounts}${DEVICE_AUTHORIZATION_PATH}`,
    { client_id: app.appId, scope: scopes.join(" ") },
    { Authorization: `Basic ${basic}` },
  );
  return deviceCodeOf("start the authorization", body);
}

const tokenOf = (body: Body): FeishuUserToken | null => {
  const accessToken = text(body.access_token);
  if (!accessToken) return null;
  return {
    accessToken,
    refreshToken: text(body.refresh_token) || undefined,
    expiresAt: new Date(Date.now() + seconds(body.expires_in, 7200) * 1000),
    scopes: text(body.scope).split(" ").filter(Boolean),
  };
};

export async function pollFeishuUserAuthorization(
  fetchImpl: typeof fetch,
  app: FeishuApp,
  deviceCode: string,
): Promise<FeishuAuthorizationPoll> {
  const { body } = await postForm(
    fetchImpl,
    `${FEISHU_ENDPOINTS[app.brand].accounts}${TOKEN_PATH}`,
    {
      grant_type: DEVICE_GRANT,
      device_code: deviceCode,
      client_id: app.appId,
      client_secret: app.appSecret,
    },
  );
  const token = tokenOf(body);
  return token ? { status: "authorized", token } : pendingOrFailed(body);
}

/**
 * A new token pair; the old refresh token is spent by this call. `scopes` cuts
 * the new access token down to what is listed — leaving it out gives back
 * everything the app holds, so it is required here.
 */
export async function refreshFeishuUserToken(
  fetchImpl: typeof fetch,
  app: FeishuApp,
  refreshToken: string,
  scopes: readonly string[],
): Promise<FeishuUserToken> {
  if (scopes.length === 0) throw new Error("A Feishu refresh needs the scopes to keep");
  const { body } = await postForm(
    fetchImpl,
    `${FEISHU_ENDPOINTS[app.brand].accounts}${TOKEN_PATH}`,
    {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: app.appId,
      client_secret: app.appSecret,
      scope: scopes.join(" "),
    },
  );
  const token = tokenOf(body);
  if (!token) throw refusal("refresh the authorization", body);
  return token;
}
