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

1. Prefer a remote MCP server with OAuth dynamic registration. Resolve it with
   `resolveMcpOauthManifest` (one server at a time: under heavy parallel load a failed
   metadata fetch silently falls back to guessed `/authorize` and `/register` URLs) and
   pin the result as an explicit entry. Busabase Cloud resolves an entry that only has
   `mcpServerUrl` at connect time, but Buda uses every entry as written, so an entry
   without endpoints works in Busabase only.
2. Prove the registration before listing it: register a client with each host's real
   callback (`https://busabase.com/api/integrations/oauth/callback`,
   `https://buda.im/api/integrations/oauth/callback`) and open the authorization URL.
   It must reach the provider's sign-in or consent page. Advertising
   `registration_endpoint` is not enough. On 2026-12-21 these refused:
   - redirect domain not on the provider's allowlist (`invalid_redirect_uri`): Feishu,
     Lark, Tencent Docs, Intercom, Square, Gamma, Semrush, Raindrop, WP Umbrella;
   - registration only for approved partners: Dropbox, Figma;
   - the provider's client limit reached: Cal.com.
   These need the host's domain allowlisted by the provider, not code.
3. Check the registration response grants `refresh_token`. ClickUp, Coda, GitLab and
   Ahrefs registered clients with `authorization_code` only, so a connection lasts as
   long as one access token (two hours at GitLab) and then needs reconnecting.
4. A provider without dynamic registration is `registrationMode: "static"`; each host
   app reads its client from `<PREFIX>_<PROVIDER>_CLIENT_ID` and `_CLIENT_SECRET`.
5. A server that only takes an API key or personal access token goes in
   `MCP_HEADER_TOKEN_PROVIDERS` (Busabase Cloud offers these; Buda does not yet).

## Rules for host apps

- Register a client once per provider (or per registration endpoint) and reuse it for
  every connection. A registration per connection leaves dead apps at the provider.
- Pass an SSRF-guarded `fetchImpl` whenever the URL came from a person: discovery,
  registration, token requests and MCP sessions all accept one.
- Refresh under a row lock. Providers that rotate refresh tokens reject the second of
  two concurrent refreshes, which would wrongly ask the person to reconnect.
- Never show provider response bodies to people or agents; the typed errors here carry
  everything needed for a safe message.
