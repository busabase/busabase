import { hasCapability } from "busabase-contract/domains";

/**
 * The detail route a node's sidebar row links to, or `null` when its type has no
 * detail screen. A Base is addressed by slug under `/base`; every other type by
 * `/{type}/{slug}`. Pure and client-safe, so the member workbench and the public
 * shared-folder page link to the same place.
 */
export function nodeHref(node: { type: string; slug: string }): string | null {
  if (node.type === "base") {
    return node.slug ? `/base/${node.slug}` : null;
  }
  return hasCapability(node.type, "hasDetail") ? `/${node.type}/${node.slug}` : null;
}
