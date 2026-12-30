import { describe, expect, it } from "vitest";

import { clientIpFromForwardedFor } from "./forwarded-client-ip";

describe("clientIpFromForwardedFor", () => {
  it("takes the address the proxy appended, not one the client prepended", () => {
    // The client sent `x-forwarded-for: 8.8.8.8`; its proxy appended the real
    // socket address after it.
    expect(clientIpFromForwardedFor("8.8.8.8, 203.0.113.9")).toBe("203.0.113.9");
  });

  it("skips private proxy hops on the right to reach the visitor", () => {
    expect(clientIpFromForwardedFor("8.8.8.8, 203.0.113.9, 10.0.0.2")).toBe("203.0.113.9");
    expect(clientIpFromForwardedFor("203.0.113.9, 172.16.4.1, 192.168.0.10, 127.0.0.1")).toBe(
      "203.0.113.9",
    );
  });

  it("returns the leftmost entry when every entry is a proxy-range address", () => {
    expect(clientIpFromForwardedFor("192.168.1.50")).toBe("192.168.1.50");
    expect(clientIpFromForwardedFor("192.168.1.50, 10.0.0.2, 127.0.0.1")).toBe("192.168.1.50");
  });

  it("treats every trusted range as a proxy hop", () => {
    const visitor = "198.51.100.23";
    for (const hop of [
      "127.0.0.1",
      "127.255.255.254",
      "10.200.3.4",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.255.1",
      "169.254.10.20",
      "100.64.0.1",
      "100.127.255.254",
      "::1",
      "fe80::1",
      "febf::1",
      "fc00::1",
      "fd12:3456::1",
      "::ffff:10.0.0.2",
      "::ffff:127.0.0.1",
      "::ffff:a00:2",
    ]) {
      expect(clientIpFromForwardedFor(`${visitor}, ${hop}`), hop).toBe(visitor);
    }
  });

  it("does not mistake the public addresses at a range's edges for proxy hops", () => {
    for (const visitor of [
      "172.15.255.255",
      "172.32.0.1",
      "100.63.255.255",
      "100.128.0.1",
      "11.0.0.1",
      "169.255.0.1",
      "fec0::1",
      "fe00::1",
      "2001:db8::1",
    ]) {
      expect(clientIpFromForwardedFor(`8.8.8.8, ${visitor}, 10.0.0.2`), visitor).toBe(visitor);
    }
  });

  it("ignores malformed entries instead of returning or tripping over them", () => {
    expect(clientIpFromForwardedFor("8.8.8.8, not-an-ip, 203.0.113.9, unknown, 10.0.0.2")).toBe(
      "203.0.113.9",
    );
    // A junk entry appended to the right is skipped, not taken as the visitor.
    expect(clientIpFromForwardedFor("203.0.113.9, <script>, , 999.1.1.1")).toBe("203.0.113.9");
    expect(clientIpFromForwardedFor("_hidden, 1.2.3.04, 203.0.113.9:")).toBeNull();
    expect(clientIpFromForwardedFor("[203.0.113.9]")).toBeNull();
    expect(clientIpFromForwardedFor("")).toBeNull();
    expect(clientIpFromForwardedFor("  ,  ")).toBeNull();
    expect(clientIpFromForwardedFor(null)).toBeNull();
    expect(clientIpFromForwardedFor(undefined)).toBeNull();
  });

  it("strips ports and brackets, but never eats the tail of a bare IPv6 address", () => {
    expect(clientIpFromForwardedFor("203.0.113.9:51234")).toBe("203.0.113.9");
    expect(clientIpFromForwardedFor("[2001:db8::7]:443, 10.0.0.2")).toBe("2001:db8::7");
    expect(clientIpFromForwardedFor("[2001:db8::7]")).toBe("2001:db8::7");
    expect(clientIpFromForwardedFor("2001:db8::1:443")).toBe("2001:db8::1:443");
  });

  it("returns one canonical spelling per address", () => {
    expect(clientIpFromForwardedFor("2001:DB8:0:0:0:0:0:7")).toBe("2001:db8::7");
    expect(clientIpFromForwardedFor("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(clientIpFromForwardedFor("::FFFF:cb00:7109")).toBe("203.0.113.9");
    expect(clientIpFromForwardedFor("fe80::1%25eth0")).toBe("fe80::1");
  });

  it("handles IPv6 visitors behind IPv6 proxies", () => {
    expect(clientIpFromForwardedFor("2001:db8::bad, 2001:db8::7, fd00::2, ::1")).toBe(
      "2001:db8::7",
    );
    expect(clientIpFromForwardedFor("fd00::5, fe80::2")).toBe("fd00::5");
  });
});
