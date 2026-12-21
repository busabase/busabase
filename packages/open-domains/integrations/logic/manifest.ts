import type { IntegrationProviderManifest } from "../types/provider";
import type { McpOauthDescriptor } from "./oauth2-driver";

/** True when the manifest names its own endpoints (nothing left to discover). */
export const hasExplicitOauthEndpoints = (manifest: IntegrationProviderManifest): boolean =>
  Boolean(manifest.authorizationUrl && manifest.tokenUrl);

/** The part of a manifest the OAuth driver needs. Throws for an incomplete one. */
export function toMcpOauthDescriptor(manifest: IntegrationProviderManifest): McpOauthDescriptor {
  if (
    manifest.authStrategy !== "mcp_oauth2" ||
    !manifest.authorizationUrl ||
    !manifest.tokenUrl ||
    !manifest.mcpServerUrl
  ) {
    throw new Error(`Provider ${manifest.providerKey} is not a complete MCP OAuth provider`);
  }
  return {
    authorizationUrl: manifest.authorizationUrl,
    tokenUrl: manifest.tokenUrl,
    mcpServerUrl: manifest.mcpServerUrl,
    defaultScopes: manifest.defaultScopes,
    authorizationParams: manifest.authorizationParams,
    tokenParams: manifest.tokenParams,
    refreshParams: manifest.refreshParams,
    includeStateInTokenRequest: manifest.includeStateInTokenRequest,
    scopeSeparator: manifest.scopeSeparator,
    alternateAccessTokenResponsePath: manifest.alternateAccessTokenResponsePath,
  };
}

/**
 * RFC 9207: a server that names itself in `iss` must be checked by exact
 * string comparison, and a missing `iss` is rejected too. Either way the
 * response did not provably come from the server the user was sent to, so the
 * code must never be redeemed. Manifests without `issuer` skip the check.
 */
export const authorizationResponseIssuerMatches = (
  manifest: Pick<IntegrationProviderManifest, "issuer">,
  issuer: string | null | undefined,
): boolean => !manifest.issuer || issuer === manifest.issuer;
