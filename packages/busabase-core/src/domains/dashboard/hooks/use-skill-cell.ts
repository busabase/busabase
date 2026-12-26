"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { hasApiKeyLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { AssetAttachmentRef, BaseFieldVO, RecordVO } from "busabase-contract/types";
import { useCallback, useMemo, useState } from "react";
import { fmt, useCoreI18n, useIString } from "../../../i18n";
import {
  type AssetContentUrlResolver,
  useAssetContentUrlResolver,
} from "../../assets/hooks/asset-content-url-context";
import type { FileTreeFileContent, FileTreeSource } from "../components/node-detail-views";
import { useWorkspacePermissionLevel } from "../components/split-submit-button";
import { getRecordTitle } from "../helpers/change-request";
import { getSafeAttachmentUrl } from "../helpers/field";
import {
  buildSkillCellTree,
  findSkillEntryFile,
  getSkillCellFiles,
  isJunkFile,
  isSkillTextFile,
  pickedFolderPath,
  type SkillCellFile,
} from "../helpers/skill-cell";
import { useIsAnonymousVisitor } from "../visitor-context";
import { type AssetUploadClient, useAttachmentUpload } from "./use-attachment-upload";

// An asset's bytes never change under its id: an edit uploads a new asset.
const FILE_STALE_MS = Number.POSITIVE_INFINITY;

const cellFileUrl = (file: SkillCellFile, resolve: AssetContentUrlResolver | null) =>
  file.assetId && resolve ? resolve(file.assetId) : getSafeAttachmentUrl(file);

const readCellText = async (
  file: SkillCellFile,
  resolve: AssetContentUrlResolver | null,
): Promise<string> => {
  const url = cellFileUrl(file, resolve);
  if (!url) throw new Error(`No readable address for ${file.path}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not read ${file.path} (${response.status})`);
  return new TextDecoder("utf-8").decode(await response.arrayBuffer());
};

const cellTextQueryKey = (file: SkillCellFile | null) =>
  ["busabase", "skill-cell-text", file?.assetId ?? file?.url ?? null] as const;

export interface SkillCellSummary {
  /** Names the skill: `SKILL.md`'s own `name`, or null until it is read (or has none). */
  name: string | null;
  description: string | null;
  fileCount: number;
}

/**
 * What a cell shows in a table: the skill's own name and one-line description.
 * Reads only that cell's `SKILL.md`, once, and never fails: a skill without a
 * readable frontmatter is still a skill, shown by its file count.
 */
export const useSkillCellSummary = (value: unknown): SkillCellSummary => {
  const resolve = useAssetContentUrlResolver();
  const files = useMemo(() => getSkillCellFiles(value), [value]);
  const entry = findSkillEntryFile(files);
  const { data } = useQuery({
    queryKey: [...cellTextQueryKey(entry), "summary"],
    queryFn: async () => {
      if (!entry) return null;
      const [text, { parseFrontmatter }] = await Promise.all([
        readCellText(entry, resolve),
        // The YAML parser is only needed once a skill cell is on screen.
        import("busabase-package/frontmatter"),
      ]);
      try {
        const { data: frontmatter } = parseFrontmatter(text, entry.path);
        const read = (key: string) => {
          const raw = frontmatter[key];
          return typeof raw === "string" && raw.trim() ? raw.trim() : null;
        };
        return { name: read("name"), description: read("description") };
      } catch {
        return null;
      }
    },
    enabled: Boolean(entry),
    retry: 1,
    staleTime: FILE_STALE_MS,
  });
  return {
    name: data?.name ?? null,
    description: data?.description ?? null,
    fileCount: files.length,
  };
};

/** Whether this viewer may change the record's skill (or, at `write`, merge the change). */
export const useCanEditSkillCell = (
  record: RecordVO | undefined,
  level: "changeRequest" | "write" = "changeRequest",
): boolean => {
  const isAnonymous = useIsAnonymousVisitor();
  const workspacePermissionLevel = useWorkspacePermissionLevel();
  return (
    !isAnonymous &&
    record?.status === "active" &&
    hasApiKeyLevel(record.base.viewerPermissionLevel ?? workspacePermissionLevel, level)
  );
};

/**
 * One `skill` cell, open: its files as a `FileTreeSource` for the Skill view,
 * and the writes that change them. Every write is one update of this record's
 * field, so it is reviewed, merged and undone like any other cell edit.
 */
export const useSkillCell = ({
  field,
  orpc,
  record: listedRecord,
}: {
  field: BaseFieldVO;
  orpc: BusabaseQueryUtils;
  record: RecordVO;
}) => {
  const messages = useCoreI18n();
  const resolveIString = useIString();
  const queryClient = useQueryClient();
  const resolveAssetUrl = useAssetContentUrlResolver();
  const isAnonymous = useIsAnonymousVisitor();
  const canEdit = useCanEditSkillCell(listedRecord);
  const canMerge = useCanEditSkillCell(listedRecord, "write");
  const [uploading, setUploading] = useState(false);

  // The row a table hands over can be older than the record. An editor works on
  // the record itself; a visitor sees the row they were served.
  const recordOptions = orpc.records.get.queryOptions({ input: { recordId: listedRecord.id } });
  const recordQuery = useQuery({ ...recordOptions, enabled: !isAnonymous });
  const record = recordQuery.data ?? listedRecord;
  const value = record.headCommit.payload[field.slug];
  const files = useMemo(() => getSkillCellFiles(value), [value]);
  const summary = useSkillCellSummary(value);
  const recordTitle = getRecordTitle(record, messages);
  const fieldName = resolveIString(field.name);

  const uploadClient = useMemo<AssetUploadClient>(
    () => ({
      createAssetUploadUrl: (input) => orpc.assets.createUploadUrl.call(input),
      confirmAsset: (input) => orpc.assets.confirm.call(input),
      createAssetMultipartUpload: (input) => orpc.assets.createMultipartUpload.call(input),
      signAssetMultipartParts: (input) => orpc.assets.signMultipartParts.call(input),
      completeAssetMultipartUpload: (input) => orpc.assets.completeMultipartUpload.call(input),
      abortAssetMultipartUpload: (input) => orpc.assets.abortMultipartUpload.call(input),
    }),
    [orpc],
  );
  const uploadFile = useAttachmentUpload(uploadClient);

  const readLatest = useCallback(async () => {
    const latest = await orpc.records.get.call({ recordId: listedRecord.id });
    return { latest, files: getSkillCellFiles(latest.headCommit.payload[field.slug]) };
  }, [field.slug, listedRecord.id, orpc]);

  const writeFiles = useCallback(
    async (latest: RecordVO, next: readonly SkillCellFile[], mergeImmediately: boolean) => {
      const result = await orpc.records.changeRequest.call({
        operation: "update",
        recordId: latest.id,
        author: "local-editor",
        autoMerge: mergeImmediately,
        baseCommitId: latest.headCommitId,
        fields: { [field.slug]: next },
        message: fmt(messages.createNode.updateRecordMessage, {
          record: getRecordTitle(latest, messages),
        }),
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.records.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.changeRequests.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.assets.list.key() }),
      ]);
      return result.materialized
        ? { status: "merged" as const }
        : { status: "pending" as const, changeRequestId: result.id };
    },
    [field.slug, messages, orpc, queryClient],
  );

  const source = useMemo<FileTreeSource>(() => {
    const byPath = new Map(files.map((file) => [file.path, file]));
    return {
      tree: buildSkillCellTree({
        fieldSlug: field.slug,
        files,
        name: summary.name ?? fieldName,
        record,
      }),
      readFile: (path) => {
        const file = byPath.get(path) ?? null;
        return {
          queryKey: [...cellTextQueryKey(file), path],
          staleTime: FILE_STALE_MS,
          queryFn: async (): Promise<FileTreeFileContent> => {
            if (!file) throw new Error(messages.nodeDetail.couldNotReadFile);
            const isText = isSkillTextFile(file);
            return {
              nodeId: record.base.nodeId,
              path,
              encoding: isText ? "utf8" : "url",
              content: isText ? await readCellText(file, resolveAssetUrl) : "",
              mimeType: file.mimeType,
              assetId: file.assetId ?? "",
              displayName: file.fileName,
              assetUrl: cellFileUrl(file, resolveAssetUrl),
              contentHash: "",
            };
          },
        };
      },
      saveFile: canEdit
        ? async ({ file, content, mergeImmediately }) => {
            const { latest, files: current } = await readLatest();
            // The text being replaced must be the text that was opened: another
            // save of the same file would otherwise be overwritten unseen.
            const target = current.find((item) => item.path === file.path);
            if (!target || (target.assetId ?? "") !== file.assetId) {
              throw new Error(messages.recordView.skill.changedElsewhere);
            }
            const uploaded = await uploadFile(
              new File([content], target.fileName, { type: target.mimeType }),
            );
            return writeFiles(
              latest,
              current.map((item) =>
                item === target
                  ? { ...toCellFile(uploaded), fileName: target.fileName, path: target.path }
                  : item,
              ),
              mergeImmediately,
            );
          }
        : undefined,
    };
  }, [
    canEdit,
    field.slug,
    fieldName,
    files,
    messages,
    readLatest,
    record,
    resolveAssetUrl,
    summary.name,
    uploadFile,
    writeFiles,
  ]);

  /** Put a picked folder in an empty cell. Resolves null when nothing usable was picked. */
  const uploadFolder = async (picked: readonly File[]) => {
    const entries = picked
      .map((file) => ({ file, path: pickedFolderPath(file) }))
      .filter(({ path }) => !isJunkFile(path));
    if (entries.length === 0) return null;
    setUploading(true);
    try {
      const next: SkillCellFile[] = [];
      for (const { file, path } of entries) {
        const uploaded = toCellFile(await uploadFile(file));
        next.push({ ...uploaded, fileName: path.split("/").pop() ?? uploaded.fileName, path });
      }
      const { latest, files: current } = await readLatest();
      // Someone may have written the skill while this was uploading.
      if (current.length > 0) throw new Error(messages.recordView.skill.changedElsewhere);
      return await writeFiles(latest, next, canMerge);
    } finally {
      setUploading(false);
    }
  };

  return {
    canEdit,
    fieldName,
    files,
    loading: recordQuery.isLoading,
    record,
    recordTitle,
    source,
    summary,
    uploadFolder,
    uploading,
  };
};

const toCellFile = (uploaded: AssetAttachmentRef): Omit<SkillCellFile, "path"> & { path: string } =>
  ({ ...uploaded, path: uploaded.fileName }) as SkillCellFile;
