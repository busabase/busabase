import { describe, expect, it } from "vitest";
import { getMcpOauthProvider } from "../data/mcp-providers";
import {
  customMcpOauthManifest,
  McpOauthDiscoveryError,
  resolveMcpOauthManifest,
} from "./oauth-discovery";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake network: answers by URL, records every request. */
function fakeFetch(routes: Record<string, (init?: RequestInit) => Response>) {
  const requests: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    requests.push(`${init?.method ?? "GET"} ${url}`);
    const route = routes[url];
    return route ? route(init) : new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, requests };
}

const SERVER = "https://mcp.example.com/mcp";

describe("resolveMcpOauthManifest", () => {
  it("returns a manifest with explicit endpoints unchanged, without any request", async () => {
    const { fetchImpl, requests } = fakeFetch({});
    const linear = getMcpOauthProvider("linear-mcp");
    await expect(resolveMcpOauthManifest(linear, { fetchImpl })).resolves.toBe(linear);
    expect(requests).toEqual([]);
  });

  it("follows the 401 challenge to protected-resource and authorization-server metadata", async () => {
    const { fetchImpl } = fakeFetch({
      [SERVER]: () =>
        new Response("", {
          status: 401,
          headers: {
            "WWW-Authenticate":
              'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp", scope="read write"',
          },
        }),
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp": () =>
        json({
          resource: SERVER,
          authorization_servers: ["https://auth.example.com"],
          scopes_supported: ["read", "write", "admin"],
        }),
      "https://auth.example.com/.well-known/oauth-authorization-server": () =>
        json({
          issuer: "https://auth.example.com",
          authorization_endpoint: "https://auth.example.com/oauth/authorize",
          token_endpoint: "https://auth.example.com/oauth/token",
          registration_endpoint: "https://auth.example.com/oauth/register",
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_basic", "none"],
          authorization_response_iss_parameter_supported: true,
        }),
    });
    const manifest = await resolveMcpOauthManifest(
      customMcpOauthManifest({ mcpServerUrl: SERVER, displayName: "Example" }),
      { fetchImpl },
    );
    expect(manifest).toMatchObject({
      providerKey: "custom",
      authorizationUrl: "https://auth.example.com/oauth/authorize",
      tokenUrl: "https://auth.example.com/oauth/token",
      registrationUrl: "https://auth.example.com/oauth/register",
      issuer: "https://auth.example.com",
      // The challenge's scope wins over everything the server could grant.
      defaultScopes: ["read", "write"],
      authorizationParams: { response_type: "code", resource: SERVER },
      registrationParams: {
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
    });
    // A server that can do public clients is not pinned to a secret method.
    expect(manifest.registrationParams).not.toHaveProperty("token_endpoint_auth_method");
  });

  it("does not expect an iss parameter from a server that does not promise one", async () => {
    const { fetchImpl } = fakeFetch({
      "https://mcp.example.com/.well-known/oauth-authorization-server": () =>
        json({
          issuer: "https://mcp.example.com",
          authorization_endpoint: "https://mcp.example.com/authorize",
          token_endpoint: "https://mcp.example.com/token",
          registration_endpoint: "https://mcp.example.com/register",
          response_types_supported: ["code"],
          token_endpoint_auth_methods_supported: ["client_secret_post"],
        }),
    });
    const manifest = await resolveMcpOauthManifest(
      customMcpOauthManifest({ mcpServerUrl: SERVER, displayName: "Example" }),
      { fetchImpl },
    );
    expect(manifest.issuer).toBeUndefined();
    expect(manifest.registrationParams?.token_endpoint_auth_method).toBe("client_secret_post");
  });

  it("falls back to the server origin's default endpoints when nothing is published", async () => {
    const { fetchImpl } = fakeFetch({});
    const manifest = await resolveMcpOauthManifest(
      customMcpOauthManifest({ mcpServerUrl: SERVER, displayName: "Example" }),
      { fetchImpl },
    );
    expect(manifest).toMatchObject({
      authorizationUrl: "https://mcp.example.com/authorize",
      tokenUrl: "https://mcp.example.com/token",
      registrationUrl: "https://mcp.example.com/register",
      defaultScopes: [],
    });
  });

  it("refuses a server that cannot register apps on its own", async () => {
    const { fetchImpl } = fakeFetch({
      "https://mcp.example.com/.well-known/oauth-authorization-server": () =>
        json({
          issuer: "https://mcp.example.com",
          authorization_endpoint: "https://mcp.example.com/authorize",
          token_endpoint: "https://mcp.example.com/token",
          response_types_supported: ["code"],
        }),
    });
    await expect(
      resolveMcpOauthManifest(
        customMcpOauthManifest({ mcpServerUrl: SERVER, displayName: "Example" }),
        { fetchImpl },
      ),
    ).rejects.toThrow(/dynamic client registration/);
  });

  it("refuses a server without PKCE S256", async () => {
    const { fetchImpl } = fakeFetch({
      "https://mcp.example.com/.well-known/oauth-authorization-server": () =>
        json({
          issuer: "https://mcp.example.com",
          authorization_endpoint: "https://mcp.example.com/authorize",
          token_endpoint: "https://mcp.example.com/token",
          registration_endpoint: "https://mcp.example.com/register",
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["plain"],
        }),
    });
    await expect(
      resolveMcpOauthManifest(
        customMcpOauthManifest({ mcpServerUrl: SERVER, displayName: "Example" }),
        { fetchImpl },
      ),
    ).rejects.toBeInstanceOf(McpOauthDiscoveryError);
  });

  it("keeps a catalog entry's own scopes and fills in only its endpoints", async () => {
    // A catalog entry that names only its MCP server and its own scopes. Built from
    // Sentry with its pinned endpoints removed, so pinning more providers in the
    // catalog can never turn this test into a no-op.
    const sentry = {
      ...getMcpOauthProvider("sentry-mcp"),
      authorizationUrl: undefined,
      tokenUrl: undefined,
      registrationUrl: undefined,
      issuer: undefined,
    };
    expect(sentry.defaultScopes.length).toBeGreaterThan(0);
    const origin = new URL(sentry.mcpServerUrl ?? "").origin;
    const { fetchImpl, requests } = fakeFetch({
      [`${origin}/.well-known/oauth-authorization-server`]: () =>
        json({
          issuer: origin,
          authorization_endpoint: `${origin}/oauth/authorize`,
          token_endpoint: `${origin}/oauth/token`,
          registration_endpoint: `${origin}/oauth/register`,
          response_types_supported: ["code"],
        }),
    });
    const manifest = await resolveMcpOauthManifest(sentry, { fetchImpl });
    expect(manifest.providerKey).toBe("sentry-mcp");
    expect(manifest.tokenUrl).toBe(`${origin}/oauth/token`);
    expect(manifest.defaultScopes).toEqual(sentry.defaultScopes);
    // Every request went through the caller's fetch (an SSRF guard sees them all).
    expect(requests.length).toBeGreaterThan(0);
  });
});
