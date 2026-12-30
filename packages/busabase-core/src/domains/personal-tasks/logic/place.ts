import "server-only";

/** The content somebody points a note to themselves at, as they see it right now. */

import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import { busabaseNodes } from "../../../db/schema";
import { assertNodePermission } from "../../../logic/node-acl";
import { loadRecordTitles, placeOfRecord } from "../../base/logic/record-titles";
import { type Db, nodeOfRecord } from "../../tasks/logic/access";

export const describePlace = async (
  db: Db,
  { nodeId, recordId }: { nodeId?: string; recordId?: string },
): Promise<{ type: "node" | "record"; id: string; name: string; path: string }> => {
  const place = recordId ? await nodeOfRecord(db, recordId) : (nodeId ?? null);
  if (!place) throw new ORPCError("NOT_FOUND", { message: `Record not found: ${recordId}` });
  await assertNodePermission(place, "read");
  const [node] = await db
    .select({ name: busabaseNodes.name, slug: busabaseNodes.slug, type: busabaseNodes.type })
    .from(busabaseNodes)
    .where(eq(busabaseNodes.id, place))
    .limit(1);
  if (!node) throw new ORPCError("NOT_FOUND", { message: `Node not found: ${place}` });
  const page = `/${node.type}/${encodeURIComponent(node.slug)}`;
  if (!recordId) return { type: "node", id: place, name: node.name, path: page };
  const title = (await loadRecordTitles(db, [recordId])).get(recordId);
  return {
    type: "record",
    id: recordId,
    name: placeOfRecord(node.name, title),
    path: `${page}/${recordId}`,
  };
};
