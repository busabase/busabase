/** One version when all were read at the same state, null when one is missing. */
export const joinVersions = (versions: readonly (string | null | undefined)[]): string | null => {
  if (versions.some((version) => !version)) return null;
  return [...new Set(versions)].join("+").slice(0, 80);
};
