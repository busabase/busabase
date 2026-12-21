import { describe, expect, it } from "vitest";
import { getMcpOauthProvider } from "../data/mcp-providers";
import {
  applyManifestOauthClientPolicy,
  oauthClientEnvPrefix,
  readStaticOauthClientFromEnv,
  registerDynamicOauthClient,
  staticManifestOauthClient,
} from "./oauth-client-registration";

describe("readStaticOauthClientFromEnv", () => {
  it("reads <PREFIX>_<PROVIDER>_CLIENT_ID and _CLIENT_SECRET", () => {
    expect(oauthClientEnvPrefix("BUSABASE_INTEGRATION", "hubspot-mcp")).toBe(
      "BUSABASE_INTEGRATION_HUBSPOT_MCP",
    );
    expect(
      readStaticOauthClientFromEnv("BUSABASE_INTEGRATION", "hubspot-mcp", {
        BUSABASE_INTEGRATION_HUBSPOT_MCP_CLIENT_ID: " id ",
        BUSABASE_INTEGRATION_HUBSPOT_MCP_CLIENT_SECRET: "secret",
      }),
    ).toEqual({
      kind: "oauth_client",
      clientId: "id",
      clientSecret: "secret",
      tokenEndpointAuthMethod: "client_secret_post",
    });
  });

  it("needs both values", () => {
    expect(
      readStaticOauthClientFromEnv("BUDA_INTEGRATION", "hubspot-mcp", {
        BUDA_INTEGRATION_HUBSPOT_MCP_CLIENT_ID: "id",
      }),
    ).toBeNull();
  });
});

describe("staticManifestOauthClient", () => {
  it("uses the client a static manifest names, and nothing otherwise", () => {
    const named = {
      ...getMcpOauthProvider("linear-mcp"),
      registrationMode: "static" as const,
      staticClientId: "public-client",
    };
    expect(staticManifestOauthClient(named)).toEqual({
      kind: "oauth_client",
      clientId: "public-client",
      tokenEndpointAuthMethod: "none",
    });
    // Static without a named client: it comes from the environment instead.
    expect(staticManifestOauthClient(getMcpOauthProvider("vercel-mcp"))).toBeNull();
    expect(staticManifestOauthClient(getMcpOauthProvider("linear-mcp"))).toBeNull();
  });
});

describe("registerDynamicOauthClient", () => {
  const manifest = {
    ...getMcpOauthProvider("linear-mcp"),
    registrationParams: { token_endpoint_auth_method: "client_secret_post" },
  };

  it("registers the callback and returns the provider's client", async () => {
    let body: Record<string, unknown> = {};
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ client_id: "c1", client_secret: "s1" }), {
        status: 201,
      });
    }) as typeof fetch;
    const client = await registerDynamicOauthClient({
      manifest,
      callbackUrl: "https://app.example.com/callback",
      clientName: "Example",
      fetchImpl,
    });
    expect(body).toMatchObject({
      redirect_uris: ["https://app.example.com/callback"],
      client_name: "Example",
      token_endpoint_auth_method: "client_secret_post",
    });
    expect(client).toMatchObject({
      kind: "oauth_client",
      clientId: "c1",
      clientSecret: "s1",
      tokenEndpointAuthMethod: "client_secret_post",
    });
  });

  it("names the provider and status when registration is refused, never the body", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: "secret-ish detail" }), {
        status: 403,
      })) as unknown as typeof fetch;
    await expect(
      registerDynamicOauthClient({
        manifest,
        callbackUrl: "https://app.example.com/callback",
        clientName: "Example",
        fetchImpl,
      }),
    ).rejects.toThrow("Dynamic client registration failed for linear-mcp: HTTP 403");
  });
});

describe("applyManifestOauthClientPolicy", () => {
  it("lets a manifest that pins an auth method override the stored one", () => {
    const pinned = {
      ...getMcpOauthProvider("linear-mcp"),
      registrationParams: { token_endpoint_auth_method: "client_secret_basic" },
    };
    expect(
      applyManifestOauthClientPolicy(pinned, {
        kind: "oauth_client",
        clientId: "c",
        tokenEndpointAuthMethod: "none",
      }).tokenEndpointAuthMethod,
    ).toBe("client_secret_basic");
  });
});
