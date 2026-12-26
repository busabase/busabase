import { useQuery } from "@tanstack/react-query";
import type { FileTreeNodeVO } from "busabase-contract/types";
import { findRootReadme } from "busabase-core/filetree/readme-path";
import { useMemo } from "react";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";

/**
 * The README a person reads at the top of a Skill — the same root
 * `README.html` / `README.md` the web overview shows (`findRootReadme`), not
 * `SKILL.md`, which is written for agents.
 *
 * Keyed on the README's asset so a merged edit is read again instead of the
 * cached copy. A README the server hands over by URL instead of as text (a file
 * too large to inline) has no text to show here; it stays in the file list.
 */
export function useSkillReadme(fileTree: FileTreeNodeVO | null) {
  const buda = useBusabaseOrpc();
  const files = fileTree?.files;
  const readme = useMemo(
    () => (files ? findRootReadme(files.map((file) => file.path)) : null),
    [files],
  );
  const readmeFile = readme ? files?.find((file) => file.path === readme.path) : undefined;
  const nodeId = fileTree?.node.id ?? "";

  const query = useQuery({
    queryKey: [
      buda?.scopeKey ?? "no-connection",
      "skill-readme",
      nodeId,
      readme?.path ?? null,
      readmeFile?.assetId ?? null,
    ],
    enabled: !!buda && !!nodeId && !!readme,
    queryFn: async () => {
      if (!buda || !readme) return null;
      const result = await buda.client.fileTrees.readFile({
        type: "skill",
        nodeId,
        filePath: readme.path,
      });
      if (result.encoding && result.encoding !== "utf8") return null;
      return result.content.trim() ? result.content : null;
    },
  });

  return {
    readme,
    content: query.data ?? null,
    loading: !!readme && query.isLoading,
    failed: !!readme && (query.isError || (query.isSuccess && query.data === null)),
  };
}
