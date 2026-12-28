import type { NodeVO } from "busabase-contract/types";
import { NODE_TREE_PREFETCH_DEPTH } from "./node-tree-depth";

/**
 * The part of `nodes.ancestors` this caller can actually open, root-first: every
 * id down to the first folder they cannot see (`ancestorIds` keeps those,
 * `ancestors` drops them). Nothing below a hidden folder ever reaches the tree,
 * so asking for it would be a wasted request.
 *
 * A server older than `ancestors` answers without it. That yields an empty path,
 * which leaves the caller on its one-level-at-a-time expansion.
 */
export const visibleAncestorPath = (
  data: { ancestorIds: readonly string[]; ancestors?: ReadonlyArray<{ id: string }> } | undefined,
): string[] => {
  if (!data?.ancestors) return [];
  const visible = new Set(data.ancestors.map((ancestor) => ancestor.id));
  const firstHidden = data.ancestorIds.findIndex((id) => !visible.has(id));
  return data.ancestorIds.slice(0, firstHidden === -1 ? undefined : firstHidden);
};

/**
 * Which folders on `path` (root-first, starting at a top-level folder) still need
 * their own children request, given what `nodes` already holds.
 *
 * Every request returns `NODE_TREE_PREFETCH_DEPTH` levels, so a folder that is not
 * in the tree yet may already be covered by the request for one above it. Those
 * are skipped, which makes this exactly the set of requests that expanding level by
 * level ends up sending. Knowing it up front is what lets them go out together.
 */
export const unloadedPathFolders = (
  nodes: readonly NodeVO[],
  path: readonly string[],
): string[] => {
  if (path.length === 0) return [];
  const onPath = new Set(path);
  const known = new Map<string, NodeVO>();
  const visit = (list: readonly NodeVO[]) => {
    for (const node of list) {
      if (onPath.has(node.id)) known.set(node.id, node);
      visit(node.children);
    }
  };
  visit(nodes);

  const folders: string[] = [];
  // The eager root request covers the first folders, whether or not it is back yet.
  let coveredLevels = NODE_TREE_PREFETCH_DEPTH - 1;
  for (const id of path) {
    const node = known.get(id);
    const isLoaded = node ? node.children.length > 0 || !node.hasChildren : coveredLevels > 0;
    if (isLoaded) {
      coveredLevels -= 1;
    } else {
      folders.push(id);
      coveredLevels = NODE_TREE_PREFETCH_DEPTH - 1;
    }
  }
  return folders;
};
