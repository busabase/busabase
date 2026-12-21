import {
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  extractWWWAuthenticateParams,
} from "@modelcontextprotocol/sdk/client/auth.js";
import {
  type IntegrationProviderManifest,
  IntegrationProviderManifestSchema,
} from "../types/provider";
import { hasExplicitOauthEndpoints } from "./manifest";

/** The server did not publish enough OAuth metadata to connect it. */
export class McpOauthDiscoveryError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "McpOauthDiscoveryError";
  }
}

const DISCOVERY_TIMEOUT_MS = 15_000;

/** A manifest for an MCP server someone typed in: everything comes from discovery. */
export function customMcpOauthManifest(input: {
  mcpServerUrl: string;
  displayName: string;
}): IntegrationProviderManifest {
  return IntegrationProviderManifestSchema.parse({
    providerKey: "custom",
    displayName: input.displayName,
    authStrategy: "mcp_oauth2",
    registrationMode: "dynamic",
    mcpServerUrl: input.mcpServerUrl,
    tokenParams: { grant_type: "authorization_code" },
    refreshParams: { grant_type: "refresh_token" },
  });
}

/**
 * An unauthenticated `initialize`: a server that wants OAuth answers 401 and
 * may name its protected-resource metadata and required scope in
 * `WWW-Authenticate` (MCP authorization, 2025-06-18).
 */
async function probeUnauthenticated(serverUrl: string, fetchImpl: typeof fetch) {
  try {
    const response = await fetchImpl(serverUrl, {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "integration-discovery", version: "1.0.0" },
        },
      }),
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    return response.status === 401 ? extractWWWAuthenticateParams(response) : {};
  } catch {
    return {};
  }
}

const pickTokenEndpointAuthMethod = (supported: string[] | undefined) => {
  if (!supported || supported.includes("none")) return "none";
  if (supported.includes("client_secret_post")) return "client_secret_post";
  return supported.includes("client_secret_basic") ? "client_secret_basic" : "none";
};

/**
 * Fills in the endpoints of a `mcp_oauth2` manifest that only names its MCP
 * server, from the server's published metadata: protected-resource metadata
 * (RFC 9728) → authorization server metadata (RFC 8414 / OIDC discovery),
 * with the 2025-03-26 fallback of the server's own origin. Explicit manifests
 * come back unchanged.
 *
 * Every request goes through `fetchImpl`, so a caller's SSRF guard also covers
 * the authorization server a metadata document points at.
 */
export async function resolveMcpOauthManifest(
  manifest: IntegrationProviderManifest,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<IntegrationProviderManifest> {
  if (hasExplicitOauthEndpoints(manifest)) return manifest;
  if (manifest.authStrategy !== "mcp_oauth2" || !manifest.mcpServerUrl) {
    throw new McpOauthDiscoveryError(`${manifest.displayName} has no MCP server to discover`);
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const serverUrl = manifest.mcpServerUrl;
  const challenge = await probeUnauthenticated(serverUrl, fetchImpl);

  const resourceMetadata = await discoverOAuthProtectedResourceMetadata(
    serverUrl,
    { resourceMetadataUrl: challenge.resourceMetadataUrl },
    fetchImpl,
  ).catch(() => undefined);
  const authorizationServerUrl =
    resourceMetadata?.authorization_servers?.[0] ?? new URL("/", serverUrl).href;

  let metadata: Awaited<ReturnType<typeof discoverAuthorizationServerMetadata>>;
  try {
    metadata = await discoverAuthorizationServerMetadata(authorizationServerUrl, {
      fetchFn: fetchImpl,
    });
  } catch (error) {
    throw new McpOauthDiscoveryError(
      `${manifest.displayName} did not publish usable OAuth metadata`,
      { cause: error },
    );
  }
  const origin = new URL(authorizationServerUrl).origin;
  const authorizationUrl = metadata?.authorization_endpoint ?? `${origin}/authorize`;
  const tokenUrl = metadata?.token_endpoint ?? `${origin}/token`;
  const registrationUrl =
    metadata?.registration_endpoint ?? (metadata ? undefined : `${origin}/register`);
  if (manifest.registrationMode === "dynamic" && !registrationUrl) {
    throw new McpOauthDiscoveryError(
      `${manifest.displayName} does not let new apps register on their own (OAuth dynamic client registration)`,
    );
  }
  if (
    metadata?.code_challenge_methods_supported &&
    !metadata.code_challenge_methods_supported.includes("S256")
  ) {
    throw new McpOauthDiscoveryError(`${manifest.displayName} does not support PKCE (S256)`);
  }

  const scopes =
    manifest.defaultScopes.length > 0
      ? manifest.defaultScopes
      : (challenge.scope?.split(" ").filter(Boolean) ?? resourceMetadata?.scopes_supported ?? []);
  const tokenEndpointAuthMethod = pickTokenEndpointAuthMethod(
    metadata?.token_endpoint_auth_methods_supported,
  );
  const issuerParameterSupported =
    metadata &&
    "authorization_response_iss_parameter_supported" in metadata &&
    metadata.authorization_response_iss_parameter_supported === true;

  return IntegrationProviderManifestSchema.parse({
    ...manifest,
    authorizationUrl,
    tokenUrl,
    ...(registrationUrl ? { registrationUrl } : {}),
    ...(issuerParameterSupported && metadata?.issuer ? { issuer: metadata.issuer } : {}),
    defaultScopes: scopes,
    authorizationParams: {
      response_type: "code",
      ...(resourceMetadata?.resource ? { resource: resourceMetadata.resource } : {}),
      ...manifest.authorizationParams,
    },
    // RFC 7591 defaults to the authorization_code grant only; ask for refresh
    // tokens explicitly or many servers never issue one. A non-default auth
    // method is pinned only when the server cannot do public clients.
    registrationParams: {
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      ...(tokenEndpointAuthMethod === "none"
        ? {}
        : { token_endpoint_auth_method: tokenEndpointAuthMethod }),
      ...manifest.registrationParams,
    },
  });
}
