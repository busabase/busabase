import { resolveAgentDistribution } from "./agent-distribution";
import { type DownloadRunner, downloadNpxPackage, npxPackageOf } from "./agent-download";

/** The two agents most computers run. The others download when first used. */
export const PREFETCHED_AGENT_SLUGS = ["codex-acp", "claude-acp"] as const;

/** The npx package a hosted agent starts from, or null when there is nothing to download. */
export function prefetchPackageFor(slug: string): string | null {
  return npxPackageOf(resolveAgentDistribution(slug));
}

/**
 * Downloads the most used agents' ACP adapters in the background, so the first
 * Codex / Claude Code session on this host does not wait for npx. One after
 * another and best effort: a failure only means the first session downloads.
 */
export async function prefetchAgentAdapters(
  log: (line: string) => void,
  run?: DownloadRunner,
  slugs: readonly string[] = PREFETCHED_AGENT_SLUGS,
): Promise<void> {
  for (const slug of slugs) {
    const pkg = prefetchPackageFor(slug);
    if (!pkg) continue;
    const started = Date.now();
    const code = await downloadNpxPackage(pkg, run);
    log(
      code === 0
        ? `prefetched ${pkg} in ${Date.now() - started} ms`
        : `prefetch of ${pkg} did not finish (exit ${code ?? "error"}); its first session will download it`,
    );
  }
}
