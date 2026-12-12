import type { NodeTypeDefinition } from "../types";

/** A first-class workspace file node. The node row points at a Busabase Asset,
 *  while the actual bytes stay in Attachment storage. */
export const fileNodeType = {
  type: "file",
  label: "File",
  icon: "file",
  capabilities: { hasDetail: true, creatable: true, commonlyCreated: true, publicAccess: "detail" },
  operations: [
    // A new version of the same file: the node keeps its id, name, links and
    // place in the tree, and points at a newly uploaded Asset. Written through
    // the unified `PUT /nodes/{nodeId}/content` with `{ kind: "file", assetId }`;
    // the replaced Asset stays mounted as a version (`file:version` usage), so
    // it can be listed, downloaded and restored.
    {
      kind: "file_version_update",
      label: "Upload new version",
      tone: "border-blue-200 bg-blue-50 text-blue-800",
    },
  ],
} as const satisfies NodeTypeDefinition;
