import "server-only";

import { ORPCError } from "@orpc/server";
import type { NodePO } from "../../../db/schema";
import { assertNodePermission } from "../../../logic/node-acl";
import { resolveVisibleNodeOfTypes } from "../../../logic/node-resolve";

/** The workflow node the caller asked for, once they are known to hold `level` on it. */
export const authorizeWorkflow = async (
  nodeId: string,
  level: "read" | "write",
): Promise<NodePO> => {
  const node = await resolveVisibleNodeOfTypes(
    nodeId,
    ["workflow"],
    (other) =>
      new ORPCError("BAD_REQUEST", {
        message: `Node ${other.id} is a ${other.type}, not a workflow`,
      }),
  );
  await assertNodePermission(node.id, level);
  return node;
};
