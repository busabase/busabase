import {
  type IntegrationProviderManifest,
  IntegrationProviderManifestSchema,
  type McpHeaderTokenProvider,
  McpHeaderTokenProviderSchema,
} from "../types/provider";

/**
 * Remote MCP servers with OAuth, shared by every product that connects agents
 * to them. Explicit entries carry endpoints and quirks checked against the
 * live provider; add a provider here once and each product decides whether to
 * offer it. Entries with only `mcpServerUrl` are resolved from the server's
 * published OAuth metadata at connect time.
 *
 * `static` entries need a pre-registered client: `staticClientId`, or a client
 * id and secret from the environment (`readStaticOauthClientFromEnv`).
 */
function mcp(
  input: Omit<
    IntegrationProviderManifest,
    "authStrategy" | "refreshParams" | "pinnedCatalog" | "recommended"
  > & {
    recommended?: boolean;
  },
): IntegrationProviderManifest {
  return IntegrationProviderManifestSchema.parse({
    authStrategy: "mcp_oauth2",
    tokenParams: { grant_type: "authorization_code" },
    refreshParams: { grant_type: "refresh_token" },
    pinnedCatalog: false,
    recommended: false,
    ...input,
  });
}

const SLACK_MCP_SCOPES = [
  "search:read.public",
  "search:read.private",
  "search:read.mpim",
  "search:read.im",
  "search:read.files",
  "search:read.users",
  "chat:write",
  "channels:history",
  "groups:history",
  "mpim:history",
  "im:history",
  "canvases:read",
  "canvases:write",
  "users:read",
  "users:read.email",
  "reactions:write",
  "reactions:read",
  "emoji:read",
  "files:read",
  "channels:write",
  "groups:write",
  "im:write",
  "mpim:write",
  "channels:read",
  "groups:read",
  "mpim:read",
] as const;

const oauthManifests: IntegrationProviderManifest[] = [
  mcp({
    providerKey: "linear-mcp",
    displayName: "Linear",
    description: "Find, create and update issues, projects and comments.",
    docsUrl: "https://linear.app/docs/mcp",
    categories: ["popular", "productivity", "ticketing", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://mcp.linear.app/authorize",
    tokenUrl: "https://mcp.linear.app/token",
    registrationUrl: "https://mcp.linear.app/register",
    mcpServerUrl: "https://mcp.linear.app/mcp",
    authorizationParams: { response_type: "code" },
    defaultScopes: ["read", "write"],
    recommended: true,
  }),
  mcp({
    providerKey: "amplitude-mcp",
    displayName: "Amplitude (US)",
    description: "Charts, dashboards and product analytics (US data center).",
    categories: ["analytics", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://mcp.amplitude.com/authorize",
    tokenUrl: "https://mcp.amplitude.com/token",
    registrationUrl: "https://mcp.amplitude.com/register",
    mcpServerUrl: "https://mcp.amplitude.com/mcp",
    authorizationParams: { response_type: "code" },
    defaultScopes: ["offline_access"],
  }),
  mcp({
    providerKey: "amplitude-mcp-eu",
    displayName: "Amplitude (EU)",
    description: "Charts, dashboards and product analytics (EU data center).",
    categories: ["analytics", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://mcp.eu.amplitude.com/authorize",
    tokenUrl: "https://mcp.eu.amplitude.com/token",
    registrationUrl: "https://mcp.eu.amplitude.com/register",
    mcpServerUrl: "https://mcp.eu.amplitude.com/mcp",
    authorizationParams: { response_type: "code" },
    defaultScopes: ["offline_access"],
  }),
  mcp({
    providerKey: "asana-mcp",
    displayName: "Asana",
    description: "Tasks, projects and goals.",
    categories: ["productivity", "ticketing", "mcp"],
    registrationMode: "static",
    authorizationUrl: "https://app.asana.com/-/oauth_authorize",
    tokenUrl: "https://app.asana.com/-/oauth_token",
    mcpServerUrl: "https://mcp.asana.com/v2/mcp",
    authorizationParams: { response_type: "code", resource: "https://mcp.asana.com/v2" },
    defaultScopes: ["default"],
  }),
  mcp({
    providerKey: "attio-mcp",
    displayName: "Attio",
    description: "Companies, people, deals and notes in your CRM.",
    categories: ["crm", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://app.attio.com/oidc/authorize",
    tokenUrl: "https://app.attio.com/oidc/token",
    registrationUrl: "https://app.attio.com/oauth/register",
    mcpServerUrl: "https://mcp.attio.com/mcp",
    authorizationParams: { response_type: "code", resource: "https://mcp.attio.com/mcp" },
    registrationParams: {
      response_types: ["code"],
      grant_types: ["authorization_code", "refresh_token"],
    },
    scopeSeparator: "+",
    defaultScopes: [],
  }),
  mcp({
    providerKey: "canva-mcp",
    displayName: "Canva",
    description: "Find, create and export designs.",
    categories: ["design", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://mcp.canva.com/authorize",
    tokenUrl: "https://mcp.canva.com/token",
    registrationUrl: "https://mcp.canva.com/register",
    mcpServerUrl: "https://mcp.canva.com/mcp",
    authorizationParams: { response_type: "code" },
    defaultScopes: [],
  }),
  mcp({
    providerKey: "circleback-mcp",
    displayName: "Circleback",
    description: "Meeting notes, action items and transcripts.",
    categories: ["productivity", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://app.circleback.ai/api/oauth/authorize",
    tokenUrl: "https://app.circleback.ai/api/oauth/access-token",
    registrationUrl: "https://app.circleback.ai/api/oauth/register",
    mcpServerUrl: "https://circleback.ai/api/mcp",
    authorizationParams: { response_type: "code" },
    defaultScopes: [],
  }),
  mcp({
    providerKey: "digits-mcp",
    displayName: "Digits",
    categories: ["accounting", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://api.digits.com/oauth/authorize",
    tokenUrl: "https://api.digits.com/oauth/token",
    registrationUrl: "https://api.digits.com/oauth/register",
    mcpServerUrl: "https://api.digits.com/mcp",
    authorizationParams: { response_type: "code" },
    defaultScopes: [],
  }),
  mcp({
    providerKey: "dualentry-mcp",
    displayName: "Dualentry",
    categories: ["accounting", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://api.dualentry.com/mcp/authorize",
    tokenUrl: "https://api.dualentry.com/mcp/token",
    registrationUrl: "https://api.dualentry.com/mcp/register",
    mcpServerUrl: "https://api.dualentry.com/mcp/",
    authorizationParams: { response_type: "code" },
    defaultScopes: [],
  }),
  mcp({
    providerKey: "granola-mcp",
    displayName: "Granola",
    description: "Meeting notes and transcripts.",
    categories: ["productivity", "knowledge-base", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://mcp-auth.granola.ai/oauth2/authorize",
    tokenUrl: "https://mcp-auth.granola.ai/oauth2/token",
    registrationUrl: "https://mcp-auth.granola.ai/oauth2/register",
    mcpServerUrl: "https://mcp.granola.ai/mcp",
    authorizationParams: { response_type: "code", resource: "https://mcp.granola.ai/" },
    defaultScopes: ["offline_access"],
  }),
  mcp({
    providerKey: "hubspot-mcp",
    displayName: "HubSpot",
    description: "Contacts, companies, deals and tickets.",
    categories: ["marketing", "support", "crm", "mcp"],
    registrationMode: "static",
    authorizationUrl: "https://mcp.hubspot.com/oauth/authorize/user",
    tokenUrl: "https://mcp.hubspot.com/oauth/v3/token",
    mcpServerUrl: "https://mcp.hubspot.com",
    authorizationParams: { response_type: "code" },
    defaultScopes: [],
  }),
  mcp({
    providerKey: "notion-mcp",
    displayName: "Notion",
    description: "Search, read and update pages and databases.",
    docsUrl: "https://developers.notion.com/docs/mcp",
    categories: ["knowledge-base", "productivity", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://mcp.notion.com/authorize",
    tokenUrl: "https://mcp.notion.com/token",
    registrationUrl: "https://mcp.notion.com/register",
    mcpServerUrl: "https://mcp.notion.com/mcp",
    authorizationParams: { response_type: "code" },
    defaultScopes: [],
  }),
  mcp({
    providerKey: "raindrop-mcp",
    displayName: "Raindrop",
    categories: ["dev-tools", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://auth.raindrop.ai/oauth/2.1/authorize",
    tokenUrl: "https://auth.raindrop.ai/oauth/2.1/token",
    registrationUrl: "https://auth.raindrop.ai/oauth/2.1/register",
    mcpServerUrl: "https://mcp.raindrop.ai/mcp",
    authorizationParams: { response_type: "code", resource: "https://mcp.raindrop.ai/mcp" },
    defaultScopes: [],
  }),
  mcp({
    providerKey: "robinhood-mcp",
    displayName: "Robinhood",
    categories: ["finance", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://robinhood.com/oauth",
    tokenUrl: "https://api.robinhood.com/oauth2/token/",
    registrationUrl: "https://agent.robinhood.com/oauth/trading/register",
    mcpServerUrl: "https://agent.robinhood.com/mcp/trading",
    authorizationParams: {
      response_type: "code",
      resource: "https://agent.robinhood.com/mcp/trading",
    },
    defaultScopes: [],
  }),
  mcp({
    providerKey: "sanity-mcp",
    displayName: "Sanity",
    description: "Documents, schemas and releases in your content lake.",
    categories: ["cms", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://mcp.sanity.io/authorize",
    tokenUrl: "https://mcp.sanity.io/token",
    registrationUrl: "https://mcp.sanity.io/register",
    mcpServerUrl: "https://mcp.sanity.io",
    authorizationParams: { response_type: "code", resource: "https://mcp.sanity.io" },
    registrationParams: {
      response_types: ["code"],
      grant_types: ["authorization_code", "refresh_token"],
    },
    defaultScopes: ["global"],
  }),
  mcp({
    providerKey: "slack-mcp",
    displayName: "Slack",
    description: "Search and send messages, read channels and canvases.",
    categories: ["popular", "productivity", "communication", "mcp"],
    registrationMode: "static",
    authorizationUrl: "https://slack.com/oauth/v2_user/authorize",
    tokenUrl: "https://slack.com/api/oauth.v2.user.access",
    mcpServerUrl: "https://mcp.slack.com/mcp",
    authorizationParams: { response_type: "code", resource: "https://mcp.slack.com" },
    alternateAccessTokenResponsePath: "authed_user",
    scopeSeparator: ",",
    defaultScopes: [...SLACK_MCP_SCOPES],
  }),
  mcp({
    providerKey: "supabase-mcp-oauth",
    displayName: "Supabase",
    description: "Tables, SQL and edge functions of one project.",
    docsUrl: "https://supabase.com/docs/guides/getting-started/mcp",
    categories: ["dev-tools", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://api.supabase.com/v1/oauth/authorize",
    tokenUrl: "https://api.supabase.com/v1/oauth/token",
    registrationUrl: "https://api.supabase.com/platform/oauth/apps/register",
    mcpServerUrl: "https://mcp.supabase.com/mcp",
    registrationParams: { token_endpoint_auth_method: "client_secret_post" },
    authorizationParams: { response_type: "code" },
    connectionConfig: {
      projectRef: {
        title: "Project Reference",
        required: true,
        pattern: "^[a-z0-9]{20}$",
        queryParameter: "project_ref",
      },
    },
    defaultScopes: [],
  }),
  mcp({
    providerKey: "superhuman-mcp",
    displayName: "Superhuman",
    categories: ["communication", "productivity", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://mcp.auth.mail.superhuman.com/oauth2/authorize",
    tokenUrl: "https://mcp.auth.mail.superhuman.com/oauth2/token",
    registrationUrl: "https://mcp.auth.mail.superhuman.com/oauth2/register",
    mcpServerUrl: "https://mcp.mail.superhuman.com/mcp",
    authorizationParams: { response_type: "code" },
    defaultScopes: ["offline_access"],
  }),
  mcp({
    providerKey: "trigify-io-mcp",
    displayName: "Trigify IO",
    categories: ["dev-tools", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://clerk.trigify.io/oauth/authorize",
    tokenUrl: "https://clerk.trigify.io/oauth/token",
    registrationUrl: "https://clerk.trigify.io/oauth/register",
    mcpServerUrl: "https://api.trigify.io/mcp",
    authorizationParams: { response_type: "code" },
    defaultScopes: ["offline_access"],
  }),
  mcp({
    providerKey: "vercel-mcp",
    displayName: "Vercel",
    description: "Projects, deployments and their logs.",
    docsUrl: "https://vercel.com/docs/mcp/vercel-mcp",
    categories: ["dev-tools", "mcp"],
    registrationMode: "static",
    authorizationUrl: "https://vercel.com/oauth/authorize",
    tokenUrl: "https://vercel.com/api/login/oauth/token",
    mcpServerUrl: "https://mcp.vercel.com",
    authorizationParams: { response_type: "code" },
    defaultScopes: ["offline_access"],
  }),
  mcp({
    providerKey: "wordpress-mcp",
    displayName: "WordPress.com",
    categories: ["cms", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://public-api.wordpress.com/oauth2-1/authorize",
    tokenUrl: "https://public-api.wordpress.com/oauth2-1/token",
    registrationUrl: "https://public-api.wordpress.com/oauth2-1/register",
    mcpServerUrl: "https://public-api.wordpress.com/wpcom/v2/mcp/v1",
    authorizationParams: { response_type: "code" },
    defaultScopes: [],
  }),
  // WP Umbrella's MCP server lives at the host root. Its protected-resource
  // metadata names the resource without a trailing slash (sent as-is as the
  // RFC 8707 `resource`) and points at an OpenID provider under /oidc that:
  // - advertises RFC 9207 `iss` on authorization responses (seen live);
  // - accepts registration with the authorization_code and refresh_token
  //   grants. RFC 7591's default is authorization_code only, so refresh_token
  //   is requested explicitly; that the server then issues refresh tokens is
  //   not verified;
  // - offers mcp:read and mcp:write. Its authorization-details API describes
  //   them as "See your sites, backups, plugins and reports." and "Run actions
  //   on your sites: updates, backups, database optimization...", so both are
  //   requested. The client keeps whatever scopes the token response reports.
  mcp({
    providerKey: "wp-umbrella-mcp",
    displayName: "WP Umbrella",
    categories: ["cms", "dev-tools", "mcp"],
    registrationMode: "dynamic",
    authorizationUrl: "https://public-api.wp-umbrella.com/oidc/auth",
    tokenUrl: "https://public-api.wp-umbrella.com/oidc/token",
    registrationUrl: "https://public-api.wp-umbrella.com/oidc/reg",
    mcpServerUrl: "https://mcp.wp-umbrella.com/",
    issuer: "https://public-api.wp-umbrella.com/oidc",
    authorizationParams: { response_type: "code", resource: "https://mcp.wp-umbrella.com" },
    registrationParams: {
      response_types: ["code"],
      grant_types: ["authorization_code", "refresh_token"],
    },
    defaultScopes: ["mcp:read", "mcp:write"],
  }),
  // Resolved from the server's own OAuth metadata (dynamic registration).
  mcp({
    providerKey: "sentry-mcp",
    displayName: "Sentry",
    description: "Look up issues, events and releases.",
    docsUrl: "https://docs.sentry.io/product/sentry-mcp/",
    categories: ["dev-tools", "mcp"],
    registrationMode: "dynamic",
    mcpServerUrl: "https://mcp.sentry.dev/mcp",
    defaultScopes: [],
  }),
  mcp({
    providerKey: "atlassian-mcp",
    displayName: "Atlassian",
    description: "Jira issues and Confluence pages.",
    docsUrl:
      "https://support.atlassian.com/rovo/docs/getting-started-with-the-atlassian-remote-mcp-server/",
    categories: ["productivity", "ticketing", "mcp"],
    registrationMode: "dynamic",
    mcpServerUrl: "https://mcp.atlassian.com/v1/mcp",
    defaultScopes: [],
  }),
  mcp({
    providerKey: "intercom-mcp",
    displayName: "Intercom",
    description: "Conversations and contacts.",
    docsUrl: "https://developers.intercom.com/docs/guides/mcp",
    categories: ["communication", "mcp"],
    registrationMode: "dynamic",
    mcpServerUrl: "https://mcp.intercom.com/mcp",
    defaultScopes: [],
  }),
  mcp({
    providerKey: "monday-mcp",
    displayName: "monday.com",
    description: "Boards, items and updates.",
    categories: ["productivity", "mcp"],
    registrationMode: "dynamic",
    mcpServerUrl: "https://mcp.monday.com/mcp",
    defaultScopes: [],
  }),
];

export const MCP_OAUTH_PROVIDERS: readonly IntegrationProviderManifest[] = Object.freeze(
  oauthManifests.map((manifest) => Object.freeze(manifest)),
);

/** Servers connected with a pasted token instead of OAuth. */
export const MCP_HEADER_TOKEN_PROVIDERS: readonly McpHeaderTokenProvider[] = Object.freeze(
  [
    {
      providerKey: "github-mcp",
      displayName: "GitHub",
      description: "Repositories, issues, pull requests and code search.",
      docsUrl: "https://github.com/github/github-mcp-server",
      mcpServerUrl: "https://api.githubcopilot.com/mcp/",
      headerName: "Authorization",
      tokenPrefix: "Bearer ",
      tokenHint: "A GitHub personal access token (github_pat_… or ghp_…)",
    },
    {
      providerKey: "stripe-mcp",
      displayName: "Stripe",
      description: "Customers, payments, invoices and products.",
      docsUrl: "https://docs.stripe.com/mcp",
      mcpServerUrl: "https://mcp.stripe.com",
      headerName: "Authorization",
      tokenPrefix: "Bearer ",
      tokenHint: "A Stripe restricted key (rk_live_… or rk_test_…)",
    },
  ].map((provider) => Object.freeze(McpHeaderTokenProviderSchema.parse(provider))),
);

const oauthByKey = new Map(MCP_OAUTH_PROVIDERS.map((manifest) => [manifest.providerKey, manifest]));
const headerByKey = new Map(
  MCP_HEADER_TOKEN_PROVIDERS.map((provider) => [provider.providerKey, provider]),
);

export const findMcpOauthProvider = (providerKey: string) => oauthByKey.get(providerKey) ?? null;

export const getMcpOauthProvider = (providerKey: string): IntegrationProviderManifest => {
  const manifest = oauthByKey.get(providerKey);
  if (!manifest) throw new Error(`Unsupported integration provider: ${providerKey}`);
  return manifest;
};

export const findMcpHeaderTokenProvider = (providerKey: string) =>
  headerByKey.get(providerKey) ?? null;
