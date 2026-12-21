import { describe, expect, it, vi } from "vitest";
import {
  buildMcpOauthAuthorizationUrl,
  exchangeMcpOauthCode,
  isDefinitiveOAuthRejection,
  isOAuthTokenEndpointError,
  type McpOauthDescriptor,
  refreshMcpOauthToken,
} from "./oauth2-driver";

const descriptor: McpOauthDescriptor = {
  authorizationUrl: "https://mcp.example.com/authorize",
  tokenUrl: "https://mcp.example.com/token",
  mcpServerUrl: "https://mcp.example.com/mcp",
  defaultScopes: ["read", "offline_access"],
  authorizationParams: { audience: "agents" },
  tokenParams: { token_extra: "one" },
  refreshParams: { refresh_extra: "two" },
};

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("MCP OAuth2 driver", () => {
  it("builds an authorization URL with state, PKCE, scopes, and resource", () => {
    const url = new URL(
      buildMcpOauthAuthorizationUrl({
        descriptor,
        client: { clientId: "client-1" },
        callbackUrl: "https://buda.dev/api/integrations/oauth/callback",
        state: "opaque-state",
        codeChallenge: "pkce-challenge",
      }),
    );

    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      audience: "agents",
      client_id: "client-1",
      redirect_uri: "https://buda.dev/api/integrations/oauth/callback",
      response_type: "code",
      state: "opaque-state",
      code_challenge: "pkce-challenge",
      code_challenge_method: "S256",
      resource: "https://mcp.example.com/mcp",
      scope: "read offline_access",
    });
  });

  it("exchanges an authorization code using PKCE and parses expiration", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({
        access_token: "access-1",
        refresh_token: "refresh-1",
        token_type: "Bearer",
        scope: "read,write",
        expires_in: 3600,
      }),
    );

    const result = await exchangeMcpOauthCode({
      descriptor,
      client: { clientId: "client-1", clientSecret: "client-secret" },
      callbackUrl: "https://buda.dev/api/integrations/oauth/callback",
      code: "code-1",
      codeVerifier: "verifier-1",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const request = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    const body = request.body as URLSearchParams;
    expect(fetchImpl).toHaveBeenCalledWith("https://mcp.example.com/token", expect.any(Object));
    expect(Object.fromEntries(body)).toMatchObject({
      grant_type: "authorization_code",
      code: "code-1",
      redirect_uri: "https://buda.dev/api/integrations/oauth/callback",
      code_verifier: "verifier-1",
      client_id: "client-1",
      client_secret: "client-secret",
      resource: "https://mcp.example.com/mcp",
      token_extra: "one",
    });
    expect(result).toMatchObject({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      tokenType: "Bearer",
      scopes: ["read", "write"],
    });
    expect(result.expiresAt?.getTime()).toBeGreaterThan(Date.now() + 3_500_000);
  });

  it("includes state when a provider requires it during code exchange", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ access_token: "access-1" }));

    await exchangeMcpOauthCode({
      descriptor: { ...descriptor, includeStateInTokenRequest: true },
      client: { clientId: "buda-mcp", tokenEndpointAuthMethod: "none" },
      callbackUrl: "https://buda.im/api/integrations/oauth/callback",
      code: "code-1",
      codeVerifier: "verifier-1",
      state: "opaque-state",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const body = fetchImpl.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(Object.fromEntries(body)).toMatchObject({
      client_id: "buda-mcp",
      state: "opaque-state",
    });
  });

  it("rejects a provider-specific exchange when its original state is missing", async () => {
    await expect(
      exchangeMcpOauthCode({
        descriptor: { ...descriptor, includeStateInTokenRequest: true },
        client: { clientId: "buda-mcp", tokenEndpointAuthMethod: "none" },
        callbackUrl: "https://buda.im/api/integrations/oauth/callback",
        code: "code-1",
        codeVerifier: "verifier-1",
      }),
    ).rejects.toThrow("requires the original state");
  });

  it("supports nested Slack user-token responses and refresh grants", async () => {
    const slackDescriptor = {
      ...descriptor,
      alternateAccessTokenResponsePath: "authed_user",
      scopeSeparator: ",",
    };
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        authed_user: { access_token: "xoxp-user", scope: "search:read,channels:history" },
      }),
    );

    const result = await refreshMcpOauthToken({
      descriptor: slackDescriptor,
      client: { clientId: "slack-client", clientSecret: "slack-secret" },
      refreshToken: "refresh-slack",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const body = fetchImpl.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(Object.fromEntries(body)).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: "refresh-slack",
      refresh_extra: "two",
    });
    expect(result).toMatchObject({
      accessToken: "xoxp-user",
      scopes: ["search:read", "channels:history"],
      expiresAt: null,
    });
  });

  it("prefers Slack's top-level user token while reading scopes from authed_user", async () => {
    const slackDescriptor = {
      ...descriptor,
      alternateAccessTokenResponsePath: "authed_user",
      scopeSeparator: ",",
    };
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        access_token: "xoxp-top-level",
        token_type: "user",
        authed_user: {
          access_token: "xoxp-nested-fallback",
          scope: "search:read.public,chat:write",
        },
      }),
    );

    const result = await exchangeMcpOauthCode({
      descriptor: slackDescriptor,
      client: { clientId: "slack-client", clientSecret: "slack-secret" },
      callbackUrl: "https://buda.dev/api/integrations/oauth/callback",
      code: "slack-code",
      codeVerifier: "slack-verifier",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result).toMatchObject({
      accessToken: "xoxp-top-level",
      tokenType: "user",
      scopes: ["search:read.public", "chat:write"],
      expiresAt: null,
    });
  });

  it("honors client_secret_basic without duplicating credentials in the form body", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ access_token: "basic-access" }));

    await exchangeMcpOauthCode({
      descriptor,
      client: {
        clientId: "client id",
        clientSecret: "secret:value",
        tokenEndpointAuthMethod: "client_secret_basic",
      },
      callbackUrl: "https://buda.dev/api/integrations/oauth/callback",
      code: "code-basic",
      codeVerifier: "verifier-basic",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const request = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    const headers = request.headers as Record<string, string>;
    const body = request.body as URLSearchParams;
    expect(headers.Authorization).toBe(
      `Basic ${Buffer.from("client%20id:secret%3Avalue").toString("base64")}`,
    );
    expect(body.has("client_id")).toBe(false);
    expect(body.has("client_secret")).toBe(false);
  });

  it("parses a valid permission_level onto the token result", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({
        access_token: "access-1",
        refresh_token: "refresh-1",
        token_type: "Bearer",
        scope: "mcp",
        expires_in: 3600,
        permission_level: "write",
      }),
    );

    const result = await exchangeMcpOauthCode({
      descriptor,
      client: { clientId: "client-1" },
      callbackUrl: "https://buda.dev/api/integrations/oauth/callback",
      code: "code-1",
      codeVerifier: "verifier-1",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.grantedPermissionLevel).toBe("write");
  });

  it("drops an unrecognized permission_level value instead of guessing", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({
        access_token: "access-1",
        scope: "mcp",
        permission_level: "superadmin",
      }),
    );

    const result = await exchangeMcpOauthCode({
      descriptor,
      client: { clientId: "client-1" },
      callbackUrl: "https://buda.dev/api/integrations/oauth/callback",
      code: "code-1",
      codeVerifier: "verifier-1",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.grantedPermissionLevel).toBeUndefined();
  });

  it("leaves grantedPermissionLevel undefined when the provider doesn't send one (no regression)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({
        access_token: "access-1",
        refresh_token: "refresh-1",
        token_type: "Bearer",
        scope: "read,write",
        expires_in: 3600,
      }),
    );

    const result = await exchangeMcpOauthCode({
      descriptor,
      client: { clientId: "client-1", clientSecret: "client-secret" },
      callbackUrl: "https://buda.dev/api/integrations/oauth/callback",
      code: "code-1",
      codeVerifier: "verifier-1",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.grantedPermissionLevel).toBeUndefined();
    expect(result).toMatchObject({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      tokenType: "Bearer",
      scopes: ["read", "write"],
    });
  });

  it("surfaces sanitized OAuth endpoint errors", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ error: "invalid_grant", error_description: "Code expired" }, 400),
      );

    await expect(
      exchangeMcpOauthCode({
        descriptor,
        client: { clientId: "client-1" },
        callbackUrl: "https://buda.dev/api/integrations/oauth/callback",
        code: "expired-code",
        codeVerifier: "verifier",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow("OAuth token endpoint rejected the request: Code expired");
  });

  describe("refresh failure classification", () => {
    const refreshInput = (fetchImpl: ReturnType<typeof vi.fn>) => ({
      descriptor,
      client: { clientId: "client-1", clientSecret: "client-secret" },
      refreshToken: "refresh-1",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    it.each(["read", "changeRequest", "write", "manage", undefined, null, "invalid", 42])(
      "validates permission_level on refresh: %s",
      async (permissionLevel) => {
        const fetchImpl = vi
          .fn()
          .mockResolvedValue(
            jsonResponse({ access_token: "access-2", permission_level: permissionLevel }),
          );

        const token = await refreshMcpOauthToken(refreshInput(fetchImpl));

        expect(token.grantedPermissionLevel).toBe(
          typeof permissionLevel === "string" && permissionLevel !== "invalid"
            ? permissionLevel
            : undefined,
        );
      },
    );

    it("classifies invalid_grant + HTTP 400 as a definitive rejection", async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ error: "invalid_grant" }, 400));
      await expect(refreshMcpOauthToken(refreshInput(fetchImpl))).rejects.toSatisfy((error) => {
        expect(isOAuthTokenEndpointError(error)).toBe(true);
        expect(isDefinitiveOAuthRejection(error)).toBe(true);
        return true;
      });
    });

    it("classifies invalid_client + HTTP 400 as a client/config error, not definitive", async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ error: "invalid_client" }, 400));
      await expect(refreshMcpOauthToken(refreshInput(fetchImpl))).rejects.toSatisfy((error) => {
        expect(isDefinitiveOAuthRejection(error)).toBe(false);
        expect(isOAuthTokenEndpointError(error) && error.kind).toBe("client_or_config_error");
        return true;
      });
    });

    it("classifies unauthorized_client + HTTP 400 as a client/config error, not definitive", async () => {
      const fetchImpl = vi
        .fn()
        .mockResolvedValue(jsonResponse({ error: "unauthorized_client" }, 400));
      await expect(refreshMcpOauthToken(refreshInput(fetchImpl))).rejects.toSatisfy((error) => {
        expect(isDefinitiveOAuthRejection(error)).toBe(false);
        expect(isOAuthTokenEndpointError(error) && error.kind).toBe("client_or_config_error");
        return true;
      });
    });

    it("classifies invalid_grant + HTTP 429 as provider_unavailable (status overrides body)", async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ error: "invalid_grant" }, 429));
      await expect(refreshMcpOauthToken(refreshInput(fetchImpl))).rejects.toSatisfy((error) => {
        expect(isDefinitiveOAuthRejection(error)).toBe(false);
        expect(isOAuthTokenEndpointError(error) && error.kind).toBe("provider_unavailable");
        return true;
      });
    });

    it("classifies invalid_grant + HTTP 500 as provider_unavailable (status overrides body)", async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ error: "invalid_grant" }, 500));
      await expect(refreshMcpOauthToken(refreshInput(fetchImpl))).rejects.toSatisfy((error) => {
        expect(isDefinitiveOAuthRejection(error)).toBe(false);
        expect(isOAuthTokenEndpointError(error) && error.kind).toBe("provider_unavailable");
        return true;
      });
    });

    it("classifies a bare HTTP 429 with no JSON body as provider_unavailable", async () => {
      const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 429 }));
      await expect(refreshMcpOauthToken(refreshInput(fetchImpl))).rejects.toSatisfy((error) => {
        expect(isOAuthTokenEndpointError(error) && error.kind).toBe("provider_unavailable");
        return true;
      });
    });

    it("classifies a bare HTTP 500 with no JSON body as provider_unavailable", async () => {
      const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 500 }));
      await expect(refreshMcpOauthToken(refreshInput(fetchImpl))).rejects.toSatisfy((error) => {
        expect(isOAuthTokenEndpointError(error) && error.kind).toBe("provider_unavailable");
        return true;
      });
    });

    it("classifies a network/timeout failure as network_error", async () => {
      const fetchImpl = vi.fn().mockRejectedValue(new Error("fetch failed"));
      await expect(refreshMcpOauthToken(refreshInput(fetchImpl))).rejects.toSatisfy((error) => {
        expect(isOAuthTokenEndpointError(error) && error.kind).toBe("network_error");
        expect(isOAuthTokenEndpointError(error) && error.cause).toBeInstanceOf(Error);
        return true;
      });
    });

    it("classifies the unsupported-auth-method config error as client_or_config_error", async () => {
      const fetchImpl = vi.fn();
      await expect(
        refreshMcpOauthToken({
          descriptor,
          client: { clientId: "client-1", tokenEndpointAuthMethod: "bogus" },
          refreshToken: "refresh-1",
          fetchImpl: fetchImpl as unknown as typeof fetch,
        }),
      ).rejects.toSatisfy((error) => {
        expect(isOAuthTokenEndpointError(error) && error.kind).toBe("client_or_config_error");
        return true;
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("classifies the missing-client-secret config error as client_or_config_error", async () => {
      const fetchImpl = vi.fn();
      await expect(
        refreshMcpOauthToken({
          descriptor,
          client: { clientId: "client-1", tokenEndpointAuthMethod: "client_secret_post" },
          refreshToken: "refresh-1",
          fetchImpl: fetchImpl as unknown as typeof fetch,
        }),
      ).rejects.toSatisfy((error) => {
        expect(isOAuthTokenEndpointError(error) && error.kind).toBe("client_or_config_error");
        return true;
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("classifies a 2xx response missing access_token as provider_unavailable", async () => {
      const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ token_type: "Bearer" }, 200));
      await expect(refreshMcpOauthToken(refreshInput(fetchImpl))).rejects.toSatisfy((error) => {
        expect(isOAuthTokenEndpointError(error) && error.kind).toBe("provider_unavailable");
        return true;
      });
    });
  });
});
