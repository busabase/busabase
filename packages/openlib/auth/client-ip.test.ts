import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  CLOUDFLARE_CONNECTING_IP_HEADER,
  CLOUDFRONT_VIEWER_ADDRESS_HEADER,
  getCloudFrontViewerIp,
  stripPort,
  TRUSTED_CLIENT_IP_HEADER,
  withTrustedClientIp,
} from "./client-ip";

const request = (headers: Record<string, string>) =>
  new Request("https://app.example/api/auth/sign-in/email", { method: "POST", headers });

describe("stripPort", () => {
  it.each([
    ["198.51.100.7:443", "198.51.100.7"],
    ["198.51.100.7", "198.51.100.7"],
    ["[2001:db8::1]:443", "2001:db8::1"],
    ["[2001:db8::1]", "2001:db8::1"],
    // Review finding: "cut at the last colon" took the final group off IPv6.
    ["2001:db8::1", "2001:db8::1"],
    ["2001:db8:0:0:0:0:0:1", "2001:db8:0:0:0:0:0:1"],
    ["2001:db8:0:0:0:0:0:1:443", "2001:db8:0:0:0:0:0:1"],
  ])("%s → %s", (input, expected) => {
    expect(stripPort(input)).toBe(expected);
  });
});

describe("getCloudFrontViewerIp", () => {
  it("parses the CloudFront header", () => {
    expect(
      getCloudFrontViewerIp(
        new Headers({ [CLOUDFRONT_VIEWER_ADDRESS_HEADER]: "[2001:db8::7]:51234" }),
      ),
    ).toBe("2001:db8::7");
  });
});

describe("withTrustedClientIp — CloudFront trust", () => {
  // Review finding: the shared helper believed the header unconditionally, so a
  // self-hosted app (not behind our CloudFront) let a client pick its own key.
  it("ignores cloudfront-viewer-address unless the deployment opts in", () => {
    const result = withTrustedClientIp(
      request({ [CLOUDFRONT_VIEWER_ADDRESS_HEADER]: "203.0.113.9:443" }),
      {},
    );
    expect(result.headers.has(TRUSTED_CLIENT_IP_HEADER)).toBe(false);
    expect(result.headers.has(CLOUDFRONT_VIEWER_ADDRESS_HEADER)).toBe(false);
  });

  it("uses it when TRUST_CLOUDFRONT_VIEWER_ADDRESS=true", () => {
    const result = withTrustedClientIp(
      request({ [CLOUDFRONT_VIEWER_ADDRESS_HEADER]: "203.0.113.9:443" }),
      { TRUST_CLOUDFRONT_VIEWER_ADDRESS: "true" },
    );
    expect(result.headers.get(TRUSTED_CLIENT_IP_HEADER)).toBe("203.0.113.9");
  });

  it("uses it when the app passes trustCloudFront explicitly", () => {
    const result = withTrustedClientIp(
      request({ [CLOUDFRONT_VIEWER_ADDRESS_HEADER]: "203.0.113.9:443" }),
      {},
      { trustCloudFront: true },
    );
    expect(result.headers.get(TRUSTED_CLIENT_IP_HEADER)).toBe("203.0.113.9");
  });

  it("never lets a caller-written x-real-client-ip through", () => {
    const result = withTrustedClientIp(request({ [TRUSTED_CLIENT_IP_HEADER]: "10.0.0.1" }), {});
    expect(result.headers.has(TRUSTED_CLIENT_IP_HEADER)).toBe(false);
  });
});

describe("withTrustedClientIp — Cloudflare trust", () => {
  const trusted = { TRUST_CF_CONNECTING_IP: "true" };

  it("uses cf-connecting-ip as the client IP when the deployment sits behind Cloudflare", () => {
    const req = withTrustedClientIp(
      request({
        [CLOUDFLARE_CONNECTING_IP_HEADER]: " 198.51.100.9 ",
        "x-forwarded-for": "203.0.113.1, 198.51.100.9",
      }),
      trusted,
    );
    expect(req.headers.get(TRUSTED_CLIENT_IP_HEADER)).toBe("198.51.100.9");
    expect(req.headers.get("x-forwarded-for")).toBeNull();
  });

  it("ignores and drops cf-connecting-ip by default", () => {
    const req = withTrustedClientIp(
      request({ [CLOUDFLARE_CONNECTING_IP_HEADER]: "198.51.100.9" }),
      {},
    );
    expect(req.headers.get(TRUSTED_CLIENT_IP_HEADER)).toBeNull();
    expect(req.headers.get(CLOUDFLARE_CONNECTING_IP_HEADER)).toBeNull();
  });

  it("does not let a Cloudflare deployment believe a client-sent CloudFront header", () => {
    const req = withTrustedClientIp(
      request({
        [CLOUDFLARE_CONNECTING_IP_HEADER]: "198.51.100.9",
        [CLOUDFRONT_VIEWER_ADDRESS_HEADER]: "192.0.2.50:443",
      }),
      trusted,
    );
    expect(req.headers.get(TRUSTED_CLIENT_IP_HEADER)).toBe("198.51.100.9");
    expect(req.headers.get(CLOUDFRONT_VIEWER_ADDRESS_HEADER)).toBeNull();
  });

  it("strips a forged x-real-client-ip even when cf-connecting-ip is absent", () => {
    const req = withTrustedClientIp(request({ [TRUSTED_CLIENT_IP_HEADER]: "6.6.6.6" }), trusted);
    expect(req.headers.get(TRUSTED_CLIENT_IP_HEADER)).toBeNull();
  });
});
