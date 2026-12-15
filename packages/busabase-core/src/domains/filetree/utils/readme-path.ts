/**
 * The human-facing readme at the root of a Skill's file tree, if it has one.
 *
 * `SKILL.md` is written for agents; a `README.md` / `README.html` next to it is
 * the page a person reads — the same split public skill repositories use. HTML
 * wins over Markdown (the same rule a folder readme follows), and the match is
 * case-insensitive because `Readme.md` and `readme.md` are both common in the
 * wild. Only the root counts: a README inside `references/` documents that
 * folder, not the skill.
 */
const README_FORMATS = [
  { name: "readme.html", format: "html" },
  { name: "readme.htm", format: "html" },
  { name: "readme.md", format: "markdown" },
  { name: "readme.markdown", format: "markdown" },
] as const;

export type FileTreeReadmeFormat = (typeof README_FORMATS)[number]["format"];

export interface FileTreeReadme {
  path: string;
  format: FileTreeReadmeFormat;
}

export const findRootReadme = (paths: readonly string[]): FileTreeReadme | null => {
  const rootByLowerName = new Map<string, string>();
  for (const path of paths) {
    if (path.includes("/")) continue;
    const lower = path.toLowerCase();
    if (!rootByLowerName.has(lower)) rootByLowerName.set(lower, path);
  }
  for (const candidate of README_FORMATS) {
    const path = rootByLowerName.get(candidate.name);
    if (path) return { path, format: candidate.format };
  }
  return null;
};
