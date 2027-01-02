const SEMVER_PATTERN = /\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?/;

/**
 * Agent CLIs report their version in free-form `--version` output
 * (`codex-cli 0.46.0`, `claude 2.0.1 (Claude Code)`), while registry entries use
 * a bare `1.2.3`. Show the first semantic version as `v1.2.3`; when the text
 * has no version in it, show it as reported instead of guessing.
 */
export const formatVersionBadge = (raw: string): string => {
  const text = raw.trim();
  const match = SEMVER_PATTERN.exec(text);
  return match ? `v${match[0]}` : text;
};
