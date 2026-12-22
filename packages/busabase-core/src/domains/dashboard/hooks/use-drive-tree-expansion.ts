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
 *
 * `startCollapsed` flips that starting state: every folder starts closed until
 * the reader opens it. The record page uses it for a cell holding many files,
 * so the fields below are not pushed off the page.
 */
export function useDriveTreeExpansion(
  folders: readonly string[],
  { startCollapsed = false }: { startCollapsed?: boolean } = {},
) {
  // The folders the reader has toggled away from the starting state.
  const [toggled, setToggled] = useState<ReadonlySet<string>>(() => new Set());
  const expanded = useMemo(
    () => new Set(folders.filter((folder) => toggled.has(folder) === startCollapsed)),
    [folders, startCollapsed, toggled],
  );
  const onExpandedChange = useCallback(
    (next: Set<string>) => {
      setToggled(new Set(folders.filter((folder) => next.has(folder) === startCollapsed)));
    },
    [folders, startCollapsed],
  );
  /** Open `folder` and every folder above it. */
  const reveal = useCallback(
    (folder: string) => {
      setToggled((current) => {
        const chain = driveFolderChain(folder);
        if (chain.every((path) => current.has(path) === startCollapsed)) return current;
        const next = new Set(current);
        for (const path of chain) {
          if (startCollapsed) next.add(path);
          else next.delete(path);
        }
        return next;
      });
    },
    [startCollapsed],
  );
  return { expanded, onExpandedChange, reveal };
}
