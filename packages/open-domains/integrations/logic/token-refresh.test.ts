import { describe, expect, it } from "vitest";
import { OAuthTokenEndpointError } from "./oauth2-driver";
import { classifyTokenRefreshFailure, tokenNeedsRefresh } from "./token-refresh";

describe("tokenNeedsRefresh", () => {
  const now = Date.UTC(2026, 0, 1);
  it("refreshes a token inside the skew window, not one comfortably valid", () => {
    expect(tokenNeedsRefresh(new Date(now + 30_000), now)).toBe(true);
    expect(tokenNeedsRefresh(new Date(now + 5 * 60_000), now)).toBe(false);
  });
  it("never refreshes a token without an expiry", () => {
    expect(tokenNeedsRefresh(null, now)).toBe(false);
  });
});

describe("classifyTokenRefreshFailure", () => {
  const endpointError = (kind: OAuthTokenEndpointError["kind"]) =>
    new OAuthTokenEndpointError("token endpoint failed", kind, { httpStatus: 400 });

  it("sends a definitive rejection to reconnecting", () => {
    expect(classifyTokenRefreshFailure(endpointError("definitive_rejection"))).toBe(
      "reauthorization_required",
    );
  });
  it("treats provider outages and network errors as temporary", () => {
    expect(classifyTokenRefreshFailure(endpointError("provider_unavailable"))).toBe(
      "temporarily_unavailable",
    );
    expect(classifyTokenRefreshFailure(endpointError("network_error"))).toBe(
      "temporarily_unavailable",
    );
  });
  it("treats client problems and anything unknown as unavailable, not temporary", () => {
    expect(classifyTokenRefreshFailure(endpointError("client_or_config_error"))).toBe(
      "integration_unavailable",
    );
    expect(classifyTokenRefreshFailure(new Error("manifest incomplete"))).toBe(
      "integration_unavailable",
    );
  });
});
