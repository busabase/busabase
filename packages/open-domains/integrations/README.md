# Integrations

Connect an agent product to remote MCP servers (Notion, Linear, Slack, any URL) on
behalf of a person or a team. This folder is the provider-neutral part: what each
provider needs, how to authorize against it, and how to talk to its MCP server.
Where connections are stored, who owns them and how credentials are encrypted stay
in the host app.

## Layout

| Path | What it does |
| --- | --- |
| `types/provider.ts` | `IntegrationProviderManifest` (an OAuth provider) and `McpHeaderTokenProvider` (a server you paste a token for). |
| `data/mcp-providers.ts` | The reviewed provider catalog. Adding an integration is usually one entry here. |
| `logic/oauth-discovery.ts` | Turns a manifest that only names its MCP server (or a typed-in URL) into a full one, from the server's published OAuth metadata. |
| `logic/oauth-client-registration.ts` | The app the host registers with a provider: dynamic registration (RFC 7591), a client named by the manifest, or one from `<PREFIX>_<PROVIDER>_CLIENT_ID/SECRET`. |
| `logic/oauth2-driver.ts` | Authorization URL, code exchange, refresh, and the typed `OAuthTokenEndpointError` every failure is classified by. |
| `logic/oauth-pkce.ts` | `state` and PKCE values. |
| `logic/token-refresh.ts` | When to refresh, and how a failed refresh looks to the person (`reauthorization_required` / `temporarily_unavailable` / `integration_unavailable`). |
| `logic/manifest.ts` | Manifest helpers: the OAuth descriptor, the RFC 9207 issuer check. |
| `logic/mcp-client.ts` | MCP sessions: Streamable HTTP with an HTTP+SSE fallback, paginated tool listing, calls that refuse tools the server does not list. |
| `utils/connection-config.ts` | Per-connection settings a provider asks for (Supabase's project). |

## Adding a provider

1. Prefer a remote MCP server with OAuth dynamic registration: an entry with only
   `providerKey`, `displayName`, `description` and `mcpServerUrl` is resolved at
   connect time by `resolveMcpOauthManifest`.
2. Pin `authorizationUrl` / `tokenUrl` (and any quirks such as
   `alternateAccessTokenResponsePath` or `issuer`) only after checking them against
   the live provider. Explicit entries are used as written.
3. A provider without dynamic registration is `registrationMode: "static"`; each host
   app reads its client from `<PREFIX>_<PROVIDER>_CLIENT_ID` and `_CLIENT_SECRET`.
4. A server that only takes an API key or personal access token goes in
   `MCP_HEADER_TOKEN_PROVIDERS`.

## Rules for host apps

- Register a client once per provider (or per registration endpoint) and reuse it for
  every connection. A registration per connection leaves dead apps at the provider.
- Pass an SSRF-guarded `fetchImpl` whenever the URL came from a person: discovery,
  registration, token requests and MCP sessions all accept one.
- Refresh under a row lock. Providers that rotate refresh tokens reject the second of
  two concurrent refreshes, which would wrongly ask the person to reconnect.
- Never show provider response bodies to people or agents; the typed errors here carry
  everything needed for a safe message.
