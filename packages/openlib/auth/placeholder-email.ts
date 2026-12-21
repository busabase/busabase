/**
 * Pure and isomorphic: used by sign-in logic (server) and by account UI
 * (NavUser, account settings) to avoid showing an address nobody can read.
 */

/**
 * Emails Better Auth / our own plugins invent for providers that return no
 * address (WeChat). Such a user has no inbox we can reach: prompt them to add a
 * real one, and never treat the address as proof of anything.
 */
export const isPlaceholderEmail = (email: string | null | undefined): boolean => {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  // Better Auth `createPlaceholderEmail`: `<id>@<namespace>.placeholder.invalid`
  if (normalized.endsWith(".placeholder.invalid") || normalized.endsWith("@placeholder.invalid"))
    return true;
  // Buda WeChat mini program plugin: `wx-mp-<id>@users.buda.im`
  return /^wx-mp-[^@]+@users\.buda\.im$/.test(normalized);
};
