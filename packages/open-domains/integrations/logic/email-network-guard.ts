import { type LookupAddress, lookup } from "node:dns";
import { isIP } from "node:net";
import type { EmailServer } from "../types/email";
import { EmailIntegrationError, type EmailProtocol } from "./email-errors";

/**
 * Where an email connection may go. The host of a `custom-email` account is
 * typed by a person, so before connecting the name is resolved, every address
 * is checked against non-public ranges, and the connection is made to the
 * checked address (TLS SNI and certificate verification still use the name),
 * so a DNS answer that changes between the check and the connect cannot reach
 * an internal service.
 */

/** Standard ports only: an unusual port is how an internal service would be reached. */
export const EMAIL_ALLOWED_PORTS: Record<
  EmailProtocol,
  Record<EmailServer["security"], readonly number[]>
> = {
  imap: { tls: [993], starttls: [143] },
  smtp: { tls: [465], starttls: [587, 25] },
};

const parseIpv4 = (text: string): number[] | null => {
  const parts = text.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return null;
  const bytes = parts.map(Number);
  return bytes.every((byte) => byte <= 255) ? bytes : null;
};

const parseIpv6 = (text: string): number[] | null => {
  let address = text.split("%")[0] ?? "";
  let embedded: number[] = [];
  const dotted = address.match(/(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  if (dotted) {
    const bytes = parseIpv4(dotted);
    if (!bytes) return null;
    embedded = bytes;
    address = address.slice(0, -dotted.length);
    if (address.endsWith(":") && !address.endsWith("::")) address = address.slice(0, -1);
  }
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const groupsOf = (part: string | undefined) => (part ? part.split(":") : []);
  const head = groupsOf(halves[0]);
  const tail = groupsOf(halves[1]);
  const wanted = 8 - embedded.length / 2;
  const fill = wanted - head.length - tail.length;
  if (halves.length === 1 ? fill !== 0 : fill < 0) return null;
  const groups = [...head, ...Array<string>(fill).fill("0"), ...tail];
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/i.test(group))) return null;
  return [
    ...groups.flatMap((group) => [
      Number.parseInt(group, 16) >> 8,
      Number.parseInt(group, 16) & 0xff,
    ]),
    ...embedded,
  ];
};

interface Cidr {
  bytes: number[];
  bits: number;
}

const parseCidr = (value: string): Cidr => {
  const [address = "", bits = ""] = value.split("/");
  const bytes = address.includes(":") ? parseIpv6(address) : parseIpv4(address);
  if (!bytes) throw new Error(`Invalid CIDR ${value}`);
  return { bytes, bits: Number(bits) };
};

const inCidr = (bytes: number[], cidr: Cidr): boolean => {
  if (bytes.length !== cidr.bytes.length) return false;
  for (let bit = 0; bit < cidr.bits; bit += 8) {
    const remaining = Math.min(8, cidr.bits - bit);
    const mask = (0xff << (8 - remaining)) & 0xff;
    const index = bit / 8;
    if (((bytes[index] ?? 0) & mask) !== ((cidr.bytes[index] ?? 0) & mask)) return false;
  }
  return true;
};

const BLOCKED_IPV4 = [
  "0.0.0.0/8", // "this network", incl. the unspecified 0.0.0.0
  "10.0.0.0/8",
  "100.64.0.0/10", // carrier-grade NAT
  "127.0.0.0/8",
  "169.254.0.0/16", // link-local, incl. cloud metadata 169.254.169.254
  "172.16.0.0/12",
  "192.0.0.0/24", // IETF protocol assignments
  "192.0.2.0/24", // documentation
  "192.168.0.0/16",
  "198.51.100.0/24", // documentation
  "203.0.113.0/24", // documentation
  "224.0.0.0/4", // multicast
  "240.0.0.0/4", // reserved, incl. broadcast 255.255.255.255
  // 198.18.0.0/15 (benchmarking) is left out on purpose: fake-IP proxies answer every name with it.
].map(parseCidr);

const BLOCKED_IPV6 = [
  "::/128", // unspecified
  "::1/128", // loopback
  "64:ff9b:1::/48", // local-use NAT64
  "100::/64", // discard
  "2001::/32", // Teredo
  "2001:db8::/32", // documentation
  "fc00::/7", // unique local
  "fe80::/10", // link-local
  "fec0::/10", // site-local (deprecated)
  "ff00::/8", // multicast
].map(parseCidr);

/** IPv6 forms that carry an IPv4 address, checked against the IPv4 list. */
const IPV4_CARRYING_IPV6: { cidr: Cidr; offset: number }[] = [
  { cidr: parseCidr("::ffff:0:0/96"), offset: 12 }, // IPv4-mapped
  { cidr: parseCidr("::/96"), offset: 12 }, // IPv4-compatible (deprecated)
  { cidr: parseCidr("64:ff9b::/96"), offset: 12 }, // NAT64
  { cidr: parseCidr("2002::/16"), offset: 2 }, // 6to4
];

/**
 * Whether a literal IPv4/IPv6 address is one an email connection must not
 * reach: loopback, private, link-local, CGNAT, unspecified, multicast,
 * reserved, unique-local, or an IPv6 form wrapping any of those. Anything that
 * does not parse as an IP address counts as blocked.
 */
export const isBlockedIpAddress = (address: string): boolean => {
  const family = isIP(address);
  if (family === 4) {
    const bytes = parseIpv4(address);
    return !bytes || BLOCKED_IPV4.some((cidr) => inCidr(bytes, cidr));
  }
  if (family === 6) {
    const bytes = parseIpv6(address);
    if (!bytes) return true;
    if (BLOCKED_IPV6.some((cidr) => inCidr(bytes, cidr))) return true;
    for (const { cidr, offset } of IPV4_CARRYING_IPV6) {
      if (!inCidr(bytes, cidr)) continue;
      const ipv4 = bytes.slice(offset, offset + 4);
      if (BLOCKED_IPV4.some((blocked) => inCidr(ipv4, blocked))) return true;
    }
    return false;
  }
  return true;
};

const lookupAll = (host: string) =>
  new Promise<LookupAddress[]>((resolve, reject) => {
    lookup(host, { all: true }, (error, addresses) => {
      if (error) reject(error);
      else resolve(addresses);
    });
  });

export interface EmailConnectTarget {
  /** What to open the socket to: a checked IP address, or the host name when the guard is off. */
  host: string;
  /** The name for TLS SNI and certificate verification, when `host` is an address resolved from it. */
  servername?: string;
}

/**
 * Checks the port, resolves the host and refuses non-public addresses
 * (`blocked_host`). `allowPrivateNetwork` skips every check and connects by
 * name: local development and tests only.
 */
export const resolveEmailConnectTarget = async (
  server: EmailServer,
  protocol: EmailProtocol,
  options: { allowPrivateNetwork?: boolean },
): Promise<EmailConnectTarget> => {
  if (options.allowPrivateNetwork) return { host: server.host };
  const label = protocol === "imap" ? "IMAP" : "SMTP";
  const ports = EMAIL_ALLOWED_PORTS[protocol][server.security];
  if (!ports.includes(server.port)) {
    throw new EmailIntegrationError(
      "blocked_host",
      `${label} port ${server.port} is not allowed with ${server.security === "tls" ? "TLS" : "STARTTLS"}; use ${ports.join(" or ")}.`,
    );
  }
  const host = server.host.trim().replace(/\.$/, "").toLowerCase();
  if (isIP(host)) {
    if (isBlockedIpAddress(host)) {
      throw new EmailIntegrationError(
        "blocked_host",
        `${label} server ${host} is not a public address.`,
      );
    }
    return { host };
  }
  let addresses: LookupAddress[];
  try {
    addresses = await lookupAll(host);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
    throw new EmailIntegrationError(
      "connection_failed",
      `Could not find the ${label} server ${host}${code ? ` (${code})` : ""}. Check the server name.`,
    );
  }
  if (addresses.length === 0) {
    throw new EmailIntegrationError(
      "connection_failed",
      `Could not find the ${label} server ${host}.`,
    );
  }
  if (addresses.some((entry) => isBlockedIpAddress(entry.address))) {
    throw new EmailIntegrationError(
      "blocked_host",
      `${label} server ${host} resolves to a private or reserved address.`,
    );
  }
  // IPv4 first: a server without IPv6 routing would otherwise fail where connecting by name would not.
  const chosen = addresses.find((entry) => entry.family === 4) ?? addresses[0];
  return { host: chosen?.address ?? host, servername: host };
};
