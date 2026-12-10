import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runWithBusabaseContext } from "../src/context";
import { getDb } from "../src/db";
import {
  busabaseAuditEvents,
  busabaseChangeRequests,
  busabaseCommits,
  busabaseNodes,
  busabaseOperations,
} from "../src/db/schema";
import { busabaseRouter } from "../src/router";

/**
 * A Base's own Activity page (`activity.listForNode` on the Base's node) must
 * show the changes made to the records inside it. Record change requests and
 * operations carry only `baseId` (no `nodeId`), so a nodeId-only query used to
 * miss them, and the Base's audit events about them were then dropped because
 * their change request was not in that list. Clearing a single-select cell in
 * the grid left no trace on the Base Activity page.
 *
 * The newly included rows must still respect access: each change request is
 * shown only to a caller who may read every node it touches.
 */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
type Run = <T>(fn: () => Promise<T>) => Promise<T>;
type Items = Awaited<ReturnType<Client["activity"]["listForNode"]>>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const SPACE = "node-activity-records";
const OWNER = "nar-owner";
const MEMBER = "nar-member";

const asOwner: Run = (fn) =>
  runWithBusabaseContext(
    { spaceId: SPACE, actorId: OWNER, isSpaceManager: true, permissionLevel: "manage" },
    fn,
  );
const asMember: Run = (fn) =>
  runWithBusabaseContext(
    { spaceId: SPACE, actorId: MEMBER, isSpaceManager: false, permissionLevel: "write" },
    fn,
  );

const recordOperationsOf = (items: Items, recordId: string) =>
  items.flatMap((item) => {
    if (item.kind !== "operation") return [];
    const operation = item.changeRequest.operations.find((op) => op.id === item.operationId);
    return operation?.targetRecordId === recordId ? [operation.operation] : [];
  });

const changeRequestIdsOf = (items: Items) =>
  new Set(
    items.flatMap((item) =>
      item.kind === "audit"
        ? item.auditEvent.changeRequestId
          ? [item.auditEvent.changeRequestId]
          : []
        : [item.changeRequest.id],
    ),
  );

describe("activity.listForNode — a Base shows its records' changes", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let baseId = "";
  let baseNodeId = "";
  let baseSlug = "";
  let recordId = "";
  let privateBaseNodeId = "";
  let crossScopeChangeRequestId = "";
  let detachedChangeRequestId = "";

  const listAs = (run: Run, nodeId = baseNodeId) =>
    run(() => client.activity.listForNode({ nodeId, limit: 50 }));

  /** A raw change request (CR + operation + commit), for scopes the API cannot produce. */
  const insertChangeRequest = async (
    id: string,
    operation: {
      baseId: string | null;
      nodeId?: string | null;
      kind: "record_update" | "node_create";
      payload: Record<string, unknown>;
      targetRecordId?: string;
    },
  ) => {
    const db = await getDb();
    await db.insert(busabaseChangeRequests).values({
      id,
      spaceId: SPACE,
      baseId,
      status: "merged",
      submittedBy: OWNER,
    });
    await db.insert(busabaseCommits).values({
      id: `cmt_${id}`,
      spaceId: SPACE,
      operationId: `opr_${id}`,
      payload: operation.payload,
      operation: operation.kind,
      author: OWNER,
    });
    await db.insert(busabaseOperations).values({
      id: `opr_${id}`,
      spaceId: SPACE,
      changeRequestId: id,
      baseId: operation.baseId,
      nodeId: operation.nodeId ?? null,
      targetType: operation.baseId ? "base" : "node",
      targetRecordId: operation.targetRecordId ?? null,
      operation: operation.kind,
      status: "merged",
      headCommitId: `cmt_${id}`,
      position: 0,
    });
    await db.insert(busabaseAuditEvents).values({
      id: `aud_${id}`,
      spaceId: SPACE,
      action: "change_request.merged",
      actorId: OWNER,
      baseId,
      changeRequestId: id,
      metadata: {},
      createdAt: new Date(Date.now() + 60_000),
    });
  };

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-node-activity-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-node-activity-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);

    await asOwner(async () => {
      const base = await client.bases.create({
        slug: "tasks",
        name: "Tasks",
        fields: [
          { slug: "name", name: "Name", type: "text", required: true, options: {} },
          {
            slug: "status",
            name: "Status",
            type: "select",
            required: false,
            options: {
              choices: [
                { id: "todo", name: "Todo" },
                { id: "done", name: "Done" },
              ],
            },
          },
        ],
        autoMerge: true,
      });
      baseId = base.id;
      baseNodeId = base.nodeId;
      baseSlug = base.slug;

      const created = await client.bases.createChangeRequest({
        baseId,
        fields: { name: "Write report", status: "todo" },
        autoMerge: true,
      });
      if (!created.materialized) throw new Error("expected the create to merge");
      recordId = created.id;

      // What the grid sends when the single-select's "x" is pressed: a partial
      // update setting the select to "".
      const cleared = await client.records.changeRequest({
        operation: "update",
        recordId,
        fields: { status: "" },
        autoMerge: true,
      });
      if (!cleared.materialized) throw new Error("expected the update to merge");

      // A private folder the member cannot see, holding a private Base.
      await client.nodes.createChangeRequest({
        operations: [{ kind: "create", nodeType: "folder", slug: "secret", name: "Secret" }],
        autoMerge: true,
      });
      const db = await getDb();
      const [secret] = await db
        .select({ id: busabaseNodes.id })
        .from(busabaseNodes)
        .where(and(eq(busabaseNodes.spaceId, SPACE), eq(busabaseNodes.slug, "secret")));
      if (!secret) throw new Error("missing secret folder");
      await client.nodes.updateVisibility({ nodeId: secret.id, visibility: "private" });
      const privateBase = await client.bases.create({
        slug: "payroll",
        name: "Payroll",
        fields: [{ slug: "name", name: "Name", type: "text", required: true, options: {} }],
        parentNodeId: secret.id,
        autoMerge: true,
      });
      privateBaseNodeId = privateBase.nodeId;

      // A change request on this Base that ALSO creates a node inside the
      // private folder: its scope reaches past what the member may read.
      crossScopeChangeRequestId = "crq_nar_cross_scope";
      await insertChangeRequest(crossScopeChangeRequestId, {
        baseId,
        kind: "record_update",
        targetRecordId: recordId,
        payload: { name: "Write report (v2)" },
      });
      await (await getDb()).insert(busabaseOperations).values({
        id: `opr_${crossScopeChangeRequestId}_node`,
        spaceId: SPACE,
        changeRequestId: crossScopeChangeRequestId,
        baseId: null,
        nodeId: null,
        targetType: "node",
        operation: "node_create",
        status: "merged",
        headCommitId: `cmt_${crossScopeChangeRequestId}`,
        position: 1,
      });
      await (await getDb())
        .update(busabaseCommits)
        .set({ payload: { parentNodeId: secret.id, name: "Leak", slug: "leak" } })
        .where(eq(busabaseCommits.id, `cmt_${crossScopeChangeRequestId}`));

      // A Base audit event whose change request has no operation row on this
      // Base (its only operation targets the workspace root): its visibility
      // must come from loading that change request itself.
      detachedChangeRequestId = "crq_nar_detached";
      await insertChangeRequest(detachedChangeRequestId, {
        baseId: null,
        kind: "node_create",
        payload: { name: "Elsewhere", slug: "elsewhere" },
      });
    });
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  it("lists the record update as an operation row of this Base", async () => {
    const items = await listAs(asOwner);
    expect(recordOperationsOf(items, recordId)).toContain("record_update");
  });

  it("keeps the audit events about the record, with the record attached for its link", async () => {
    const items = await listAs(asOwner);
    const recordAudits = items.filter(
      (item) => item.kind === "audit" && item.auditEvent.recordId === recordId,
    );
    expect(recordAudits.length).toBeGreaterThan(0);
    for (const item of recordAudits) {
      if (item.kind !== "audit") continue;
      expect(item.record?.id).toBe(recordId);
      expect(item.record?.base.slug).toBe(baseSlug);
    }
  });

  it("still lists the Base's own history (its creation) alongside", async () => {
    const items = await listAs(asOwner);
    const ownOperations = items.flatMap((item) => {
      if (item.kind !== "operation") return [];
      const operation = item.changeRequest.operations.find((op) => op.id === item.operationId);
      return operation && !operation.targetRecordId ? [operation.operation] : [];
    });
    // Creating the Base is a `node_create` operation on its own node.
    expect(ownOperations).toContain("node_create");
  });

  it("shows a Base audit event whose change request has no operation on this Base", async () => {
    const items = await listAs(asOwner);
    expect(
      items.some(
        (item) => item.kind === "audit" && item.auditEvent.id === `aud_${detachedChangeRequestId}`,
      ),
    ).toBe(true);
  });

  it("shows a workspace member the record changes of a Base they can read", async () => {
    const items = await listAs(asMember);
    expect(recordOperationsOf(items, recordId)).toContain("record_update");
  });

  it("hides from the member a record change request that also reaches a private folder", async () => {
    const ownerIds = changeRequestIdsOf(await listAs(asOwner));
    const memberIds = changeRequestIdsOf(await listAs(asMember));
    expect(ownerIds.has(crossScopeChangeRequestId)).toBe(true);
    expect(memberIds.has(crossScopeChangeRequestId)).toBe(false);
  });

  it("refuses the member a private Base's Activity outright, without revealing it exists", async () => {
    await expect(listAs(asMember, privateBaseNodeId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const ownerItems = await listAs(asOwner, privateBaseNodeId);
    expect(ownerItems.length).toBeGreaterThan(0);
  });
});
