import { BlockList, isIP, SocketAddress } from "node:net";

/**
 * Addresses that belong to the hops between a visitor and this server rather
 * than to the visitor: loopback, RFC 1918 private ranges, link-local, carrier-
 * grade NAT and IPv6 unique-local. The same list as Rails'
 * `ActionDispatch::RemoteIp::TRUSTED_PROXIES`, plus CGNAT (100.64/10), which is
 * where a container platform or a Tailscale-style overlay puts its proxies.
 *
 * IPv4-mapped IPv6 forms (`::ffff:10.0.0.2`) are folded to plain IPv4 before
 * the check (see `normalizeEntry`), so they are covered by the IPv4 ranges.
 */
const TRUSTED_PROXY_RANGES = (() => {
  const ranges = new BlockList();
  ranges.addSubnet("127.0.0.0", 8, "ipv4");
  ranges.addSubnet("10.0.0.0", 8, "ipv4");
  ranges.addSubnet("172.16.0.0", 12, "ipv4");
  ranges.addSubnet("192.168.0.0", 16, "ipv4");
  ranges.addSubnet("169.254.0.0", 16, "ipv4");
  ranges.addSubnet("100.64.0.0", 10, "ipv4");
  ranges.addAddress("::1", "ipv6");
  ranges.addSubnet("fe80::", 10, "ipv6");
  ranges.addSubnet("fc00::", 7, "ipv6");
  return ranges;
})();

const IPV4_WITH_PORT = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/;
const BRACKETED_IPV6 = /^\[([^\]]+)\](?::\d{1,5})?$/;
const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/;

interface ParsedAddress {
  address: string;
  family: "ipv4" | "ipv6";
}

/**
 * One `x-forwarded-for` entry as an address, or null when it is not one.
 *
 * Accepts what proxies actually write: a bare IPv4 or IPv6 address, IPv4 with a
 * port (`203.0.113.9:51234`), and bracketed IPv6 with or without one
 * (`[2001:db8::1]:443`). An unbracketed IPv6 address is never port-stripped —
 * its trailing `:1234` is part of the address. Anything else (`unknown`,
 * RFC 7239 obfuscated identifiers, typos, injected junk) is dropped rather than
 * guessed at.
 *
 * Returned in canonical form — lower-case, `::`-compressed, zone id dropped,
 * IPv4-mapped IPv6 folded to IPv4 — so one visitor always lands on one key
 * however a proxy spelled their address.
 */
const normalizeEntry = (entry: string): ParsedAddress | null => {
  const trimmed = entry.trim();
  if (!trimmed) return null;
  const host = BRACKETED_IPV6.exec(trimmed)?.[1] ?? IPV4_WITH_PORT.exec(trimmed)?.[1] ?? trimmed;
  const version = isIP(host);
  if (version === 0) return null;
  // A bracketed host must be IPv6; `[203.0.113.9]` is not an address form.
  if (trimmed.startsWith("[") && version !== 6) return null;
  const family = version === 4 ? "ipv4" : "ipv6";
  let canonical: string;
  try {
    canonical = new SocketAddress({ address: host, family }).address;
  } catch {
    // `isIP` and `SocketAddress` share a parser, so this should not happen —
    // but a header is attacker-controlled text and must never throw here.
    return null;
  }
  const mapped = family === "ipv6" ? IPV4_MAPPED.exec(canonical)?.[1] : undefined;
  if (mapped && isIP(mapped) === 4) return { address: mapped, family: "ipv4" };
  return { address: canonical, family };
};

const isTrustedProxy = ({ address, family }: ParsedAddress): boolean =>
  TRUSTED_PROXY_RANGES.check(address, family);

/**
 * The visitor's address from an `x-forwarded-for` value, picked the way Rails'
 * `ActionDispatch::RemoteIp` picks it.
 *
 * Every proxy APPENDS the address it received the request from, so the list
 * reads left-to-right from "whatever the client claimed" to "what the last hop
 * saw". Only the right-hand end is written by infrastructure; anything to the
 * left of the first proxy's entry is text the client sent. So the list is read
 * from the RIGHT: proxy hops (private / loopback / link-local addresses) are
 * skipped, and the first address that is not one is the visitor — the address
 * the outermost proxy actually saw, which the client cannot choose. A client
 * prepending `8.8.8.8` to its own request gains nothing: the proxy's appended
 * entry sits to the right of it and is found first.
 *
 * When EVERY entry is a proxy-range address (an internal visitor, or a stack
 * with no public hop at all), the leftmost one is returned: it is the hop
 * furthest from this server, so it is the closest thing to the visitor. That
 * end is client-writable, so on an all-private path the result is only as
 * trustworthy as the network.
 *
 * Malformed entries are ignored. Null when there is no usable entry at all.
 */
export const clientIpFromForwardedFor = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const entries = value
    .split(",")
    .map(normalizeEntry)
    .filter((entry): entry is ParsedAddress => entry !== null);
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry && !isTrustedProxy(entry)) return entry.address;
  }
  return entries[0]?.address ?? null;
};
