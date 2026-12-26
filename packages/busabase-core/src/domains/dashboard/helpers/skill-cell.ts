import type { FileTreeNodeVO, RecordVO } from "busabase-contract/types";
import { detectFileType, FileType } from "previewfile-core/utils/file-types";
import { getDriveFieldEntries } from "./field";

/** The entry file that makes a folder a skill. */
export const SKILL_ENTRY_PATH = "SKILL.md";

export type SkillCellFile = ReturnType<typeof getDriveFieldEntries>[number];

export const getSkillCellFiles = (value: unknown): SkillCellFile[] => getDriveFieldEntries(value);

/** The cell's root `SKILL.md`, whatever its letter case, or null before one is written. */
export const findSkillEntryFile = (files: readonly SkillCellFile[]): SkillCellFile | null =>
  files.find((file) => file.path === SKILL_ENTRY_PATH) ??
  files.find((file) => file.path.toLowerCase() === SKILL_ENTRY_PATH.toLowerCase()) ??
  null;

const TEXT_MIME =
  /^(?:text\/|application\/(?:json|xml|yaml|x-yaml|javascript|x-sh|toml)\b|image\/svg)/;

/** Whether a file opens as text (and can be edited) rather than as media. */
export const isSkillTextFile = (file: { fileName: string; mimeType: string }): boolean => {
  if (TEXT_MIME.test(file.mimeType)) return true;
  if (/\.(?:html?|svg)$/i.test(file.fileName)) return true;
  const type = detectFileType(file);
  return type === FileType.MARKDOWN || type === FileType.CODE || type === FileType.TEXT;
};

/** The `files` input of a folder picker, without the picked folder's own name. */
export const pickedFolderPath = (file: { name: string; webkitRelativePath?: string }): string => {
  const segments = (file.webkitRelativePath || file.name).split("/");
  return segments.length > 1 ? segments.slice(1).join("/") : (segments[0] ?? file.name);
};

/** Files an operating system drops into every folder; never part of a skill. */
export const isJunkFile = (path: string): boolean =>
  path
    .split("/")
    .some((part) => part === ".DS_Store" || part === "Thumbs.db" || part === "__MACOSX") ||
  path.split("/").includes(".git");

/**
 * A skill cell as the file tree a Skill node answers with, so the same view can
 * draw both. The tree is not a node: its id only keys the view's state, and the
 * routes that take a node id are never called for it (see `FileTreeSource`).
 */
export const buildSkillCellTree = ({
  fieldSlug,
  files,
  name,
  record,
}: {
  fieldSlug: string;
  files: readonly SkillCellFile[];
  name: string;
  record: RecordVO;
}): FileTreeNodeVO => ({
  node: {
    id: `${record.id}:${fieldSlug}`,
    parentId: record.base.nodeId,
    type: "skill",
    slug: `${record.id}-${fieldSlug}`,
    name,
    description: "",
    metadata: {},
    explicitVisibility: null,
    position: 0,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    baseId: null,
    children: [],
  },
  entryFile: findSkillEntryFile(files)?.path ?? files[0]?.path ?? SKILL_ENTRY_PATH,
  visibility: "workspace",
  version: record.headCommitId,
  files: [...files]
    .sort((left, right) => left.path.localeCompare(right.path))
    .map((file) => ({
      path: file.path,
      name: file.fileName,
      size: file.size,
      updatedAt: null,
      mimeType: file.mimeType,
      assetId: file.assetId ?? "",
      displayName: file.fileName,
    })),
  fileCount: files.length,
});
