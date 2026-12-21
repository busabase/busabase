"use client";

import { useCallback, useMemo, useState } from "react";

/** `a/b/c` → [`a`, `a/b`, `a/b/c`]: a folder and every folder it sits in. */
export const driveFolderChain = (folder: string): string[] => {
  const segments = folder.split("/").filter(Boolean);
  return segments.map((_, index) => segments.slice(0, index + 1).join("/"));
};

/**
 * Every folder of a drive tree starts open and stays open unless the reader
 * closes it — so a folder that appears later (an upload, a move, a live
 * refresh) shows its files straight away instead of arriving collapsed.
 */
export function useDriveTreeExpansion(folders: readonly string[]) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const expanded = useMemo(
    () => new Set(folders.filter((folder) => !collapsed.has(folder))),
    [collapsed, folders],
  );
  const onExpandedChange = useCallback(
    (next: Set<string>) => {
      setCollapsed(new Set(folders.filter((folder) => !next.has(folder))));
    },
    [folders],
  );
  /** Open `folder` and every folder above it. */
  const reveal = useCallback((folder: string) => {
    setCollapsed((current) => {
      const chain = driveFolderChain(folder);
      if (!chain.some((path) => current.has(path))) return current;
      const next = new Set(current);
      for (const path of chain) next.delete(path);
      return next;
    });
  }, []);
  return { expanded, onExpandedChange, reveal };
}
