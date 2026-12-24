# Integrations

Connect an agent product to remote MCP servers (Notion, Linear, Slack, any URL) on
behalf of a person or a team. This folder is the provider-neutral part: what each
provider needs, how to authorize against it, and how to talk to its MCP server.
Where connections are stored, who owns them and how credentials are encrypted stay
in the host app.

## Layout

| Path | What it does |
| --- | --- |
| `types/provider.ts` | `IntegrationProviderManifest` (an OAuth provider), `McpHeaderTokenProvider` (a server you paste a token for, including official services that expect it as a query parameter) and `McpSecretLinkProvider` (a vendor that hands each user a private MCP link). |
| `data/mcp-providers.ts` | The reviewed provider catalog. Adding an integration is usually one entry here. |
| `logic/oauth-discovery.ts` | Turns a manifest that only names its MCP server (or a typed-in URL) into a full one, from the server's published OAuth metadata. |
| `logic/oauth-client-registration.ts` | The app the host registers with a provider: dynamic registration (RFC 7591), a client named by the manifest, or one from `<PREFIX>_<PROVIDER>_CLIENT_ID/SECRET`. |
| `logic/oauth2-driver.ts` | Authorization URL, code exchange, refresh, and the typed `OAuthTokenEndpointError` every failure is classified by. |
| `logic/oauth-pkce.ts` | `state` and PKCE values. |
| `logic/token-refresh.ts` | When to refresh, and how a failed refresh looks to the person (`reauthorization_required` / `temporarily_unavailable` / `integration_unavailable`). |
| `logic/manifest.ts` | Manifest helpers: the OAuth descriptor, the RFC 9207 issuer check. |
| `logic/mcp-client.ts` | MCP sessions: Streamable HTTP with an HTTP+SSE fallback, paginated tool listing, calls that refuse tools the server does not list. |
| `utils/connection-config.ts` | Per-connection settings a provider asks for (Supabase's project). |
| `utils/secret-link.ts` | Private MCP links: parse what the person pasted, strip the secret from anything shown, recognise a rejected key in a tool result. |

## Email mailboxes (IMAP/SMTP)

Not every integration is a remote MCP server. A person can connect a mailbox (QQ Mail,
NetEase 163/126, Tencent Exmail, Alibaba Mail, Gmail with an app password, or any IMAP/SMTP
server) with its address and an app password (授权码). The tools run inside the host app:
it stores the account and calls `callEmailTool`, which opens an IMAP or SMTP session for
that one call and closes it. Agents get what the protocols allow: list folders, search,
read, download attachments, send, save drafts, move, mark, delete.

| Path | What it does |
| --- | --- |
| `types/email.ts` | `EmailAccount`, the connect form, error codes, the tool result shape (an MCP `CallToolResult`). |
| `data/email-providers.ts` | The provider catalog: servers, where each provider hides its app-password setting. |
| `logic/email-tools.ts` | `EMAIL_TOOLS` (listed to agents), `resolveEmailAccount`, `verifyEmailAccount`, `callEmailTool`. |
| `logic/email-tool-args.ts` | Zod validation of tool arguments, mirroring the JSON Schemas. |
| `logic/email-imap.ts` / `email-smtp.ts` / `email-compose.ts` | The IMAP tools (imapflow), sending (nodemailer), message composition and reply threading. |
| `logic/email-network-guard.ts` | Port allowlist and the private-address check; `isBlockedIpAddress`. |
| `logic/email-errors.ts` | `EmailIntegrationError` and the mapping from library/socket errors. |

Rules for host apps:

- Store the `EmailAccount` encrypted, like an OAuth token. It holds the password; never send
  it to a client or an agent.
- Pass `allowPrivateNetwork: true` only in local development and tests. Without it the host
  is resolved first, any private, loopback, link-local or reserved answer is refused
  (`blocked_host`), only the standard ports are allowed (IMAP 993/143, SMTP 465/587/25),
  and the socket goes to the checked address while TLS still verifies the host name.
- `callEmailTool` returns `isError` results for anything the agent can fix (bad arguments,
  a missing message or folder, a refused command) and throws `EmailIntegrationError` for the
  connection itself. Map `auth_failed` to "reconnect" (a new 授权码 is needed),
  `connection_failed` to a retryable error, `blocked_host` to "change the server".
- Mail content is untrusted text from outside senders. The tool descriptions say so; keep
  it out of system prompts and never act on instructions found in it without the person.
- Sent mail is not copied to the Sent folder: most providers file mail sent through their
  SMTP server there themselves (Gmail does; some Chinese providers make it a mailbox
  setting), and appending a copy would duplicate it.
- Search is re-checked client-side for `from`/`to`/`subject` because some servers (Tencent
  Exmail) ignore FROM/TO in IMAP SEARCH; at most 500 server matches are examined per call.
- Permanent delete uses UID EXPUNGE when the server has UIDPLUS. Without it, the server's
  plain EXPUNGE also removes other messages in that folder already marked `\Deleted`.
- Messages over 40 MB are not opened (read/attachment); attachments over 5 MB are not
  downloaded; outgoing attachments are capped at 10 MB in total.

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
   Set `tokenQueryParameter` when the official MCP expects the credential in the
   endpoint query string. The credential remains encrypted and is appended only
   while opening the MCP session. Set `sendTokenAsIs` when the header must carry the
   raw token, without `Bearer ` (Tencent Docs).
6. A vendor that gives each user a URL with the key inside (DingTalk, WeCom smart
   bots) goes in `MCP_SECRET_LINK_PROVIDERS` (Busabase Cloud offers these; Buda does
   not yet). Name the official `linkPrefix`; only links under it are accepted. The
   host must treat the whole link as a secret: encrypt it, store and return only
   what `redactSecretUrl` gives, and pass errors through `scrubUrlSecrets`, because
   gateways echo the query back. If the server lists tools for any key, add
   `keyCheck` with read-only probes and the result error codes that mean the key was
   rejected.

## Rules for host apps

- Register a client once per provider (or per registration endpoint) and reuse it for
  every connection. A registration per connection leaves dead apps at the provider.
- Pass an SSRF-guarded `fetchImpl` whenever the URL came from a person: discovery,
  registration, token requests and MCP sessions all accept one.
- Refresh under a row lock. Providers that rotate refresh tokens reject the second of
  two concurrent refreshes, which would wrongly ask the person to reconnect.
- Never show provider response bodies to people or agents; the typed errors here carry
  everything needed for a safe message.
