import { createHash, randomBytes } from "node:crypto";

/** A fresh OAuth `state` value: 32 random bytes, URL-safe. */
export const createOauthState = () => randomBytes(32).toString("base64url");

/**
 * What is stored for a `state`: a hash, so a database read alone cannot
 * complete someone's authorization.
 */
export function hashOauthState(state: string): string {
  return createHash("sha256").update(state).digest("base64url");
}

/** RFC 7636 PKCE pair (S256). */
export function createPkcePair() {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}
