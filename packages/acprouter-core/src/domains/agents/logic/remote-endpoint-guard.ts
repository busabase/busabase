import dns from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { ORPCError } from "@orpc/server";
import { LOCAL_OWNER_ID, resolveOwnerId } from "../../../context";

/**
 * Where a `remote-acp` agent may live.
 *
 * The local edition dials whatever its single owner typed — a server on the same
 * machine or network is a normal setup there. The hosted edition dials on behalf
 * of strangers from inside its own network, so an endpoint may only be an
 * encrypted address on the public internet: otherwise this server could be sent
 * to its own neighbours (server-side request forgery).
 *
 * `ws` does not follow redirects unless asked to, and nobody asks it to, so the
 * address checked here is the only one a dial can reach.
 */

// Same ranges as `packages/previewfile-core/server/http/public-fetch.ts`.
const specialPurpose = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT, incl. Alibaba Cloud metadata
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, incl. AWS/GCP/Azure metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, incl. broadcast
] as const) {
  specialPurpose.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["2001::", 23], // IETF protocol assignments, incl. Teredo
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4: embeds an arbitrary IPv4 address
  ["3fff::", 20], // documentation
] as const) {
  specialPurpose.addSubnet(network, prefix, "ipv6");
}
// Everything routable today is in 2000::/3. Loopback, unique-local, link-local,
// NAT64 and IPv4-mapped addresses all fall outside it.
const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");

export const isPublicAddress = (address: string): boolean => {
  const family = isIP(address);
  if (family === 4) return !specialPurpose.check(address, "ipv4");
  if (family === 6)
    return globalIpv6.check(address, "ipv6") && !specialPurpose.check(address, "ipv6");
  return false;
};

const refuse = (endpoint: string, reason: string) =>
  new ORPCError("BAD_REQUEST", { message: `Could not connect to "${endpoint}": ${reason}.` });

const NOT_PUBLIC = "ACP Router can only connect to addresses on the public internet";

/**
 * `dns.lookup` that fails when any address of the name is not public. Given to the
 * socket itself, so the address checked is the address connected to — a separate
 * lookup beforehand could be answered differently (DNS rebinding).
 */
const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "");
    const [first] = addresses;
    if (!first || addresses.some(({ address }) => !isPublicAddress(address))) {
      return callback(new Error(NOT_PUBLIC), "");
    }
    if (options.all) return callback(null, addresses);
    callback(null, first.address, first.family);
  });
};

/**
 * Checks `endpoint` for the current owner and returns the extra `ws` options its
 * dial must use. Throws a `BAD_REQUEST` the Add dialog can show as is.
 *
 * `trustedEndpoint` is the one address this deployment itself is configured to
 * use; it may resolve inside our own network.
 */
export const guardRemoteEndpoint = (
  endpoint: string,
  trustedEndpoint: string,
): { lookup?: LookupFunction } => {
  if (resolveOwnerId() === LOCAL_OWNER_ID) return {};
  // Operators who host this edition inside a private network opt out for all owners.
  if (process.env.ACPROUTER_ALLOW_PRIVATE_ENDPOINTS === "true") return {};

  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw refuse(endpoint, "it is not a valid URL");
  }
  const trusted = new URL(trustedEndpoint);
  if (url.origin === trusted.origin && url.pathname === trusted.pathname) return {};

  if (url.protocol !== "wss:") throw refuse(endpoint, "the address must start with wss://");

  const host = url.hostname.replace(/^\[|\]$/g, "");
  // `net` never calls `lookup` for a literal address, so those are checked here.
  if (isIP(host) && !isPublicAddress(host)) throw refuse(endpoint, NOT_PUBLIC);
  return { lookup: publicOnlyLookup };
};
