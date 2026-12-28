"use client";

import type { NodeVO } from "busabase-contract/types";
import { useEffect } from "react";
import { unloadedPathFolders } from "../utils/node-path-loading";

/**
 * Loads every folder on the way down to a node at once.
 *
 * The tree is depth-bounded, so a deep node's row needs several requests. Left to
 * the rows themselves, each one waits for the level above it to render before it
 * asks, and the wait grows with depth. `path` is already known from a single
 * `nodes.ancestors` answer, so nothing has to wait for anything else.
 *
 * This only loads. Opening the folders stays with whoever renders the tree, and a
 * folder this misses is still loaded by its own row once it is open.
 */
export function useLoadNodePath({
  nodes,
  path,
  onExpandNode,
}: {
  nodes: readonly NodeVO[];
  /** Root-first folder ids, starting at a top-level folder. Keep it referentially stable. */
  path: readonly string[];
  onExpandNode?: (nodeId: string) => void;
}) {
  useEffect(() => {
    if (!onExpandNode) return;
    for (const id of unloadedPathFolders(nodes, path)) onExpandNode(id);
  }, [nodes, path, onExpandNode]);
}
