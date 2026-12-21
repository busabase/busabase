import { z } from "zod";
import type { IntegrationProviderManifest } from "../types/provider";
import type { ProviderOauthClientCredentials } from "./oauth2-driver";

/**
 * The OAuth client a deployment uses with one provider. Registered once (or
 * configured), then reused for every connection: registering a new client per
 * connection leaves a trail of dead clients at the provider.
 */
export interface StoredOauthClient extends ProviderOauthClientCredentials {
  kind: "oauth_client";
  registrationClientUri?: string;
}

const DynamicRegistrationResponseSchema = z.object({
  client_id: z.string().min(1),
  client_secret: z.string().optional(),
  token_endpoint_auth_method: z.string().optional(),
  registration_client_uri: z.string().optional(),
});

const OAuthAuthorizationErrorSchema = z.object({
  error: z.string().optional(),
  error_description: z.string().optional(),
});

const DIGITS_INVALID_CLIENT_ERROR = "invalid client_id or redirect_uri";
const DYNAMIC_CLIENT_VALIDATION_CHALLENGE = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export function manifestTokenEndpointAuthMethod(
  manifest: IntegrationProviderManifest,
): string | undefined {
  const value = manifest.registrationParams?.token_endpoint_auth_method;
  return typeof value === "string" ? value : undefined;
}

/** A manifest that pins the token endpoint auth method overrides what was stored. */
export function applyManifestOauthClientPolicy<T extends { kind: string }>(
  manifest: IntegrationProviderManifest,
  credentials: T,
): T {
  const tokenEndpointAuthMethod = manifestTokenEndpointAuthMethod(manifest);
  if (credentials.kind !== "oauth_client" || !tokenEndpointAuthMethod) return credentials;
  return { ...credentials, tokenEndpointAuthMethod };
}

/** `linear-mcp` → `<PREFIX>_LINEAR_MCP`. */
export const oauthClientEnvPrefix = (envPrefix: string, providerKey: string) =>
  `${envPrefix}_${providerKey.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;

/**
 * A pre-registered client from `<PREFIX>_<PROVIDER>_CLIENT_ID` and
 * `_CLIENT_SECRET`, e.g. `BUDA_INTEGRATION_HUBSPOT_MCP_CLIENT_ID`.
 */
export function readStaticOauthClientFromEnv(
  envPrefix: string,
  providerKey: string,
  env: Record<string, string | undefined> = process.env,
): StoredOauthClient | null {
  const prefix = oauthClientEnvPrefix(envPrefix, providerKey);
  const clientId = env[`${prefix}_CLIENT_ID`]?.trim();
  const clientSecret = env[`${prefix}_CLIENT_SECRET`]?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    kind: "oauth_client",
    clientId,
    clientSecret,
    tokenEndpointAuthMethod: "client_secret_post",
  };
}

/** The client a `static` manifest names itself, if any. */
export function staticManifestOauthClient(
  manifest: IntegrationProviderManifest,
): StoredOauthClient | null {
  if (manifest.registrationMode !== "static" || !manifest.staticClientId) return null;
  return {
    kind: "oauth_client",
    clientId: manifest.staticClientId,
    tokenEndpointAuthMethod: manifestTokenEndpointAuthMethod(manifest) ?? "none",
  };
}

/** RFC 7591 dynamic client registration against `manifest.registrationUrl`. */
export async function registerDynamicOauthClient(input: {
  manifest: IntegrationProviderManifest;
  callbackUrl: string;
  /** Shown to the person on the provider's consent screen. */
  clientName: string;
  fetchImpl?: typeof fetch;
}): Promise<StoredOauthClient> {
  if (!input.manifest.registrationUrl) {
    throw new Error(`Provider ${input.manifest.providerKey} is missing a registration URL`);
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const tokenEndpointAuthMethod = manifestTokenEndpointAuthMethod(input.manifest) ?? "none";
  const response = await fetchImpl(input.manifest.registrationUrl, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      redirect_uris: [input.callbackUrl],
      token_endpoint_auth_method: tokenEndpointAuthMethod,
      client_name: input.clientName,
      ...input.manifest.registrationParams,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      `Dynamic client registration failed for ${input.manifest.providerKey}: HTTP ${response.status}`,
    );
  }
  const registered = DynamicRegistrationResponseSchema.parse(payload);
  return {
    kind: "oauth_client",
    clientId: registered.client_id,
    clientSecret: registered.client_secret,
    tokenEndpointAuthMethod: registered.token_endpoint_auth_method ?? tokenEndpointAuthMethod,
    registrationClientUri: registered.registration_client_uri,
  };
}

/**
 * Digits silently forgets dynamically registered clients. Probe its
 * authorization endpoint with the stored client: a specific 400 means the
 * client is gone and must be registered again. False for every other provider.
 */
export async function isRejectedDigitsDynamicClient(input: {
  manifest: IntegrationProviderManifest;
  credentials: { kind: string; clientId?: string };
  callbackUrl: string;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  if (
    input.manifest.providerKey !== "digits-mcp" ||
    input.credentials.kind !== "oauth_client" ||
    !input.credentials.clientId ||
    !input.manifest.authorizationUrl
  ) {
    return false;
  }

  const url = new URL(input.manifest.authorizationUrl);
  for (const [key, value] of Object.entries(input.manifest.authorizationParams ?? {})) {
    url.searchParams.set(key, value);
  }
  url.searchParams.set("client_id", input.credentials.clientId);
  url.searchParams.set("redirect_uri", input.callbackUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", "buda-dynamic-client-validation");
  url.searchParams.set("code_challenge", DYNAMIC_CLIENT_VALIDATION_CHALLENGE);
  url.searchParams.set("code_challenge_method", "S256");
  if (input.manifest.mcpServerUrl) {
    url.searchParams.set(
      "resource",
      input.manifest.authorizationParams?.resource ?? input.manifest.mcpServerUrl,
    );
  }

  const response = await (input.fetchImpl ?? fetch)(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status !== 400) return false;
  const parsed = OAuthAuthorizationErrorSchema.safeParse(await response.json().catch(() => null));
  return (
    parsed.success &&
    parsed.data.error === "invalid_request" &&
    parsed.data.error_description === DIGITS_INVALID_CLIENT_ERROR
  );
}
