import { z } from "zod";

export const IntegrationAuthStrategySchema = z.enum(["github_app", "mcp_oauth2", "imap_smtp"]);
export type IntegrationAuthStrategy = z.infer<typeof IntegrationAuthStrategySchema>;

export const McpClientRegistrationModeSchema = z.enum(["dynamic", "static", "cimd"]);
export type McpClientRegistrationMode = z.infer<typeof McpClientRegistrationModeSchema>;

/**
 * One external service an agent can be connected to, and everything needed to
 * authorize against it. A manifest with `authorizationUrl` / `tokenUrl` set is
 * explicit: those endpoints (and the quirks below) were checked against the
 * live provider. A `mcp_oauth2` manifest with only `mcpServerUrl` is resolved
 * at connect time by `resolveMcpOauthManifest` from the server's published
 * OAuth metadata, which is also how an arbitrary MCP URL is connected.
 */
export const IntegrationProviderManifestSchema = z.object({
  providerKey: z.string().min(1),
  displayName: z.string().min(1),
  /** One line on what an agent can do with it, for pickers. */
  description: z.string().optional(),
  docsUrl: z.string().url().optional(),
  categories: z.array(z.string()).default([]),
  authStrategy: IntegrationAuthStrategySchema,
  registrationMode: McpClientRegistrationModeSchema.nullable(),
  authorizationUrl: z.string().url().optional(),
  tokenUrl: z.string().url().optional(),
  registrationUrl: z.string().url().optional(),
  mcpServerUrl: z.string().url().optional(),
  /**
   * The authorization server's issuer identifier (RFC 8414 `issuer`). When set,
   * the OAuth callback must carry exactly this value in its `iss` parameter
   * (RFC 9207) or it is rejected before the code is redeemed. Set it for
   * servers that advertise `authorization_response_iss_parameter_supported`.
   */
  issuer: z.string().url().optional(),
  staticClientId: z.string().min(1).optional(),
  includeStateInTokenRequest: z.boolean().optional(),
  defaultScopes: z.array(z.string()).default([]),
  authorizationParams: z.record(z.string(), z.string()).optional(),
  tokenParams: z.record(z.string(), z.string()).optional(),
  refreshParams: z.record(z.string(), z.string()).optional(),
  registrationParams: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
  scopeSeparator: z.string().optional(),
  alternateAccessTokenResponsePath: z.string().optional(),
  connectionConfig: z
    .record(
      z.string(),
      z.object({
        title: z.string(),
        required: z.boolean().default(true),
        pattern: z.string().optional(),
        queryParameter: z.string().optional(),
      }),
    )
    .optional(),
  recommended: z.boolean().default(false),
  pinnedCatalog: z.boolean().default(false),
});

export type IntegrationProviderManifest = z.infer<typeof IntegrationProviderManifestSchema>;

/**
 * A remote MCP server that is connected with a token the person pastes (an
 * API key or personal access token), sent as one header on every request.
 */
export const McpHeaderTokenProviderSchema = z.object({
  providerKey: z.string().min(1),
  displayName: z.string().min(1),
  description: z.string().optional(),
  docsUrl: z.string().url().optional(),
  mcpServerUrl: z.string().url(),
  headerName: z.string().min(1),
  /** Prefixed to a pasted value that does not already carry it. */
  tokenPrefix: z.string().optional(),
  /** What to paste, e.g. "A Stripe restricted key (rk_live_… or rk_test_…)". */
  tokenHint: z.string().optional(),
  /**
   * Some official MCP services authenticate with a token query parameter
   * instead of an HTTP header. The token is still encrypted with the rest of
   * the connection credentials and is added only when a request is made.
   */
  tokenQueryParameter: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_.-]*$/)
    .optional(),
});

export type McpHeaderTokenProvider = z.infer<typeof McpHeaderTokenProviderSchema>;
