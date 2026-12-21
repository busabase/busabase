import { Buffer } from "node:buffer";

export interface McpOauthDescriptor {
  authorizationUrl: string;
  tokenUrl: string;
  mcpServerUrl: string;
  defaultScopes: readonly string[];
  authorizationParams?: Readonly<Record<string, string>>;
  tokenParams?: Readonly<Record<string, string>>;
  refreshParams?: Readonly<Record<string, string>>;
  includeStateInTokenRequest?: boolean;
  scopeSeparator?: string;
  alternateAccessTokenResponsePath?: string;
}

export interface ProviderOauthClientCredentials {
  clientId: string;
  clientSecret?: string;
  tokenEndpointAuthMethod?: string;
}

export interface OAuthTokenSet {
  accessToken: string;
  refreshToken?: string;
  tokenType?: string;
  scopes: string[];
  expiresAt: Date | null;
  /**
   * Busabase-specific extension: the API key's granted permission level
   * (`permission_level` in the raw token response), when the provider
   * returned one. Kept as a plain literal union here (not imported from
   * busabase-contract) since this driver is the generic MCP OAuth client used
   * by every provider, not just Busabase.
   */
  grantedPermissionLevel?: "read" | "changeRequest" | "write" | "manage";
}

const GRANTED_PERMISSION_LEVELS = ["read", "changeRequest", "write", "manage"] as const;

function parsePermissionLevel(
  value: unknown,
): "read" | "changeRequest" | "write" | "manage" | undefined {
  return GRANTED_PERMISSION_LEVELS.includes(value as (typeof GRANTED_PERMISSION_LEVELS)[number])
    ? (value as (typeof GRANTED_PERMISSION_LEVELS)[number])
    : undefined;
}

export type OAuthTokenEndpointFailureKind =
  | "definitive_rejection"
  | "client_or_config_error"
  | "provider_unavailable"
  | "network_error";

export class OAuthTokenEndpointError extends Error {
  readonly kind: OAuthTokenEndpointFailureKind;
  readonly oauthErrorCode?: string;
  readonly httpStatus?: number;

  constructor(
    message: string,
    kind: OAuthTokenEndpointFailureKind,
    options?: { oauthErrorCode?: string; httpStatus?: number; cause?: unknown },
  ) {
    super(message, { cause: options?.cause });
    this.name = "OAuthTokenEndpointError";
    this.kind = kind;
    this.oauthErrorCode = options?.oauthErrorCode;
    this.httpStatus = options?.httpStatus;
  }
}

export function isOAuthTokenEndpointError(error: unknown): error is OAuthTokenEndpointError {
  return error instanceof OAuthTokenEndpointError;
}

export function isDefinitiveOAuthRejection(error: unknown): boolean {
  return isOAuthTokenEndpointError(error) && error.kind === "definitive_rejection";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function nestedValue(value: unknown, path: string | undefined): unknown {
  if (!path) return value;
  let current: unknown = value;
  for (const segment of path.split(".")) {
    if (!isRecord(current)) return undefined;
    current = current[segment];
  }
  return current;
}

function parseScopes(value: unknown, fallback: readonly string[]): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value === "string") {
    return Array.from(
      new Set(
        value
          .split(/[\s,]+/)
          .map((scope) => scope.trim())
          .filter(Boolean),
      ),
    );
  }
  return [...fallback];
}

function parseTokenResponse(
  payload: unknown,
  descriptor: McpOauthDescriptor,
  now = new Date(),
): OAuthTokenSet {
  const root = isRecord(payload) ? payload : null;
  const alternateValue = nestedValue(payload, descriptor.alternateAccessTokenResponsePath);
  const alternate = isRecord(alternateValue) ? alternateValue : null;
  const rootAccessToken = stringValue(root?.access_token);
  const alternateAccessToken = alternate
    ? stringValue(alternate.access_token)
    : stringValue(alternateValue);
  const accessToken = rootAccessToken ?? alternateAccessToken;
  if (!accessToken) {
    const message =
      stringValue(root?.error_description) ?? stringValue(root?.error) ?? "Missing access token";
    throw new OAuthTokenEndpointError(
      `OAuth token exchange failed: ${message}`,
      "provider_unavailable",
    );
  }
  const token = rootAccessToken ? root : alternate;
  const rawExpiresIn = token?.expires_in;
  const expiresIn =
    typeof rawExpiresIn === "number"
      ? rawExpiresIn
      : typeof rawExpiresIn === "string"
        ? Number(rawExpiresIn)
        : Number.NaN;

  return {
    accessToken,
    refreshToken:
      stringValue(token?.refresh_token) ??
      stringValue(alternate?.refresh_token) ??
      stringValue(root?.refresh_token),
    tokenType:
      stringValue(token?.token_type) ??
      stringValue(alternate?.token_type) ??
      stringValue(root?.token_type),
    scopes: parseScopes(token?.scope ?? alternate?.scope ?? root?.scope, descriptor.defaultScopes),
    expiresAt:
      Number.isFinite(expiresIn) && expiresIn > 0
        ? new Date(now.getTime() + expiresIn * 1000)
        : null,
    grantedPermissionLevel: parsePermissionLevel(root?.permission_level),
  };
}

function appendParameters(
  target: URLSearchParams,
  values: Readonly<Record<string, string>> | undefined,
) {
  for (const [key, value] of Object.entries(values ?? {})) target.set(key, value);
}

export function buildMcpOauthAuthorizationUrl(input: {
  descriptor: McpOauthDescriptor;
  client: ProviderOauthClientCredentials;
  callbackUrl: string;
  state: string;
  codeChallenge: string;
  scopes?: string[];
}) {
  const url = new URL(input.descriptor.authorizationUrl);
  const params = url.searchParams;
  appendParameters(params, input.descriptor.authorizationParams);
  params.set("client_id", input.client.clientId);
  params.set("redirect_uri", input.callbackUrl);
  params.set("response_type", "code");
  params.set("state", input.state);
  params.set("code_challenge", input.codeChallenge);
  params.set("code_challenge_method", "S256");
  params.set(
    "resource",
    input.descriptor.authorizationParams?.resource ?? input.descriptor.mcpServerUrl,
  );
  const scopes = input.scopes ?? [...input.descriptor.defaultScopes];
  if (scopes.length > 0) params.set("scope", scopes.join(input.descriptor.scopeSeparator ?? " "));
  return url.toString();
}

async function postTokenRequest(
  descriptor: McpOauthDescriptor,
  client: ProviderOauthClientCredentials,
  body: URLSearchParams,
  fetchImpl: typeof fetch,
) {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/x-www-form-urlencoded",
  };
  const authMethod =
    client.tokenEndpointAuthMethod ?? (client.clientSecret ? "client_secret_post" : "none");
  if (authMethod === "client_secret_basic") {
    if (!client.clientSecret) {
      throw new OAuthTokenEndpointError(
        "OAuth client_secret_basic requires a client secret",
        "client_or_config_error",
      );
    }
    const username = encodeURIComponent(client.clientId);
    const password = encodeURIComponent(client.clientSecret);
    headers.Authorization = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  } else if (authMethod === "client_secret_post") {
    if (!client.clientSecret) {
      throw new OAuthTokenEndpointError(
        "OAuth client_secret_post requires a client secret",
        "client_or_config_error",
      );
    }
    body.set("client_id", client.clientId);
    body.set("client_secret", client.clientSecret);
  } else if (authMethod === "none") {
    body.set("client_id", client.clientId);
  } else {
    throw new OAuthTokenEndpointError(
      `Unsupported OAuth token endpoint auth method: ${authMethod}`,
      "client_or_config_error",
    );
  }
  body.set("resource", descriptor.authorizationParams?.resource ?? descriptor.mcpServerUrl);

  let response: Response;
  try {
    response = await fetchImpl(descriptor.tokenUrl, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (networkError) {
    throw new OAuthTokenEndpointError(
      "Network error contacting the OAuth token endpoint",
      "network_error",
      { cause: networkError },
    );
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const record = isRecord(payload) ? payload : null;
    const oauthErrorCode = stringValue(record?.error);
    const message =
      stringValue(record?.error_description) ?? oauthErrorCode ?? `HTTP ${response.status}`;
    // A 429/5xx means the request was rate-limited or the provider failed
    // server-side — it was never evaluated as a credential. This check must
    // run before the invalid_grant check so a misleading body on one of
    // these statuses can never be read as a definitive rejection.
    const kind: OAuthTokenEndpointFailureKind =
      response.status === 429 || response.status >= 500
        ? "provider_unavailable"
        : oauthErrorCode === "invalid_grant" && response.status === 400
          ? "definitive_rejection"
          : oauthErrorCode === "invalid_client" || oauthErrorCode === "unauthorized_client"
            ? "client_or_config_error"
            : "provider_unavailable";
    throw new OAuthTokenEndpointError(
      `OAuth token endpoint rejected the request: ${message}`,
      kind,
      { oauthErrorCode, httpStatus: response.status },
    );
  }
  return parseTokenResponse(payload, descriptor);
}

export async function exchangeMcpOauthCode(input: {
  descriptor: McpOauthDescriptor;
  client: ProviderOauthClientCredentials;
  callbackUrl: string;
  code: string;
  codeVerifier: string;
  state?: string;
  fetchImpl?: typeof fetch;
}) {
  const body = new URLSearchParams();
  appendParameters(body, input.descriptor.tokenParams);
  body.set("grant_type", "authorization_code");
  body.set("code", input.code);
  body.set("redirect_uri", input.callbackUrl);
  body.set("code_verifier", input.codeVerifier);
  if (input.descriptor.includeStateInTokenRequest) {
    if (!input.state) throw new Error("OAuth token exchange requires the original state");
    body.set("state", input.state);
  }
  return postTokenRequest(input.descriptor, input.client, body, input.fetchImpl ?? fetch);
}

export async function refreshMcpOauthToken(input: {
  descriptor: McpOauthDescriptor;
  client: ProviderOauthClientCredentials;
  refreshToken: string;
  fetchImpl?: typeof fetch;
}) {
  const body = new URLSearchParams();
  appendParameters(body, input.descriptor.refreshParams);
  body.set("grant_type", "refresh_token");
  body.set("refresh_token", input.refreshToken);
  return postTokenRequest(input.descriptor, input.client, body, input.fetchImpl ?? fetch);
}
