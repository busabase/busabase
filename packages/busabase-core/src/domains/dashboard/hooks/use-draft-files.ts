"use client";

import { hasApiKeyLevel } from "busabase-contract/access-control/api-key-level";
import { type ClipboardEvent, type DragEvent, useRef, useState } from "react";
import { useWorkspacePermissionLevel } from "../components/split-submit-button";
import type { AssetUploadClient } from "../helpers/asset-upload-client";
import { type AttachedFile, isPictureType, withAttachedFiles } from "../utils/attached-files";
import { useAttachmentUpload } from "./use-attachment-upload";

export interface DraftFile {
  key: number;
  name: string;
  isPicture: boolean;
  /** Null until it is uploaded. */
  assetId: string | null;
  size: number | null;
  /** 0–100 for a large file, whose upload takes a while. */
  progress: number | null;
  error: unknown;
  /** Kept to try again; a file that was there before has none. */
  source: File | null;
}

/**
 * Copying words from an office document, or cells from a sheet, puts a picture of
 * them next to them. Then the words are meant.
 */
const pastedFiles = (data: DataTransfer): File[] =>
  data.getData("text/html") && data.getData("text/plain").trim() ? [] : [...data.files];

const bringsFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

/** The files next to a text box that is being written in: picked, dropped or pasted. */
export function useDraftFiles(client: AssetUploadClient, initial: readonly AttachedFile[] = []) {
  const upload = useAttachmentUpload(client);
  // Somebody who may only read and comment has nowhere to put a file.
  const canAttach = hasApiKeyLevel(useWorkspacePermissionLevel(), "changeRequest");
  const [isOver, setIsOver] = useState(false);
  const nextKey = useRef(initial.length);
  const [files, setFiles] = useState<DraftFile[]>(() =>
    initial.map((file, key) => ({
      ...file,
      key,
      error: null,
      progress: null,
      size: null,
      source: null,
    })),
  );

  const change = (key: number, now: Partial<DraftFile>) =>
    setFiles((current) => current.map((file) => (file.key === key ? { ...file, ...now } : file)));

  const send = async (key: number, source: File) => {
    try {
      const { assetId } = await upload(source, "message", {
        onProgress: (progress) => change(key, { progress }),
      });
      if (!assetId) throw new Error("The upload completed without an Asset ID.");
      change(key, { assetId, progress: null });
    } catch (error) {
      change(key, { error, progress: null });
    }
  };

  const add = (sources: Iterable<File>) => {
    const added = [...sources].map((source) => ({
      assetId: null,
      error: null,
      isPicture: isPictureType(source.type),
      key: nextKey.current++,
      name: source.name,
      progress: null,
      size: source.size,
      source,
    }));
    if (added.length === 0) return;
    setFiles((current) => [...current, ...added]);
    for (const { key, source } of added) void send(key, source);
  };

  return {
    add,
    canAttach,
    files,
    isOver,
    /** Every file is there. One that is not would be missing without a word. */
    isReady: files.every(({ assetId }) => assetId !== null),
    remove: (key: number) => setFiles((current) => current.filter((file) => file.key !== key)),
    reset: () => setFiles([]),
    retry: ({ key, source }: DraftFile) => {
      if (!source) return;
      change(key, { error: null });
      void send(key, source);
    },
    /** The words with the files, as they are sent. */
    withFiles: (words: string) =>
      withAttachedFiles(
        words,
        files.flatMap(({ assetId, isPicture, name }) =>
          assetId ? [{ assetId, isPicture, name }] : [],
        ),
      ),
    /** For the element around the text box: takes what is dropped on it or pasted in it. */
    targetProps: canAttach
      ? {
          onDragLeave: (event: DragEvent) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsOver(false);
          },
          onDragOver: (event: DragEvent) => {
            if (!bringsFiles(event)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
            setIsOver(true);
          },
          onDrop: (event: DragEvent) => {
            if (!bringsFiles(event)) return;
            event.preventDefault();
            setIsOver(false);
            add(event.dataTransfer.files);
          },
          onPaste: (event: ClipboardEvent) => {
            const pasted = pastedFiles(event.clipboardData);
            if (pasted.length === 0) return;
            event.preventDefault();
            add(pasted);
          },
        }
      : {},
  };
}

export type DraftFiles = ReturnType<typeof useDraftFiles>;
