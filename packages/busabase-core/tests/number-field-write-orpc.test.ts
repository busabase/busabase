import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { busabaseRouter } from "../src/router";

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

/** Every way a caller can write a record must store a number field as a number. */
describe("number field writes — oRPC integration", () => {
  let client: Client;
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let baseId = "";

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-number-write-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-number-write-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
    const base = await client.bases.create({
      slug: "number-writes",
      name: "Number writes",
      fields: [
        { slug: "title", name: "Title", type: "text", required: true, options: {} },
        { slug: "version", name: "Version", type: "number", required: true, options: {} },
      ],
      autoMerge: true,
    });
    baseId = base.id;
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  const versionOf = async (title: string) => {
    const { records } = await client.records.list({ baseId, limit: 100 });
    const found = records.find((record) => record.headCommit.payload.title === title);
    return found && { id: found.id, version: found.headCommit.payload.version };
  };

  it("creates and updates, one record or many, keyed by slug or display name", async () => {
    await client.bases.createChangeRequest({
      baseId,
      fields: { title: "1.0", Version: "1.0" },
      autoMerge: true,
    });
    const single = await versionOf("1.0");
    expect(single?.version).toBe(1);

    await client.bases.createBulkChangeRequest({
      baseId,
      records: [{ title: "bulk", version: "2" }],
      autoMerge: true,
    });
    const bulk = await versionOf("bulk");
    expect(bulk?.version).toBe(2);
    if (!single || !bulk) throw new Error("Expected both records");

    await client.records.changeRequest({
      operation: "update",
      recordId: single.id,
      fields: { version: "3.5" },
      autoMerge: true,
    });
    expect((await versionOf("1.0"))?.version).toBe(3.5);

    await client.bases.createBulkUpdateChangeRequest({
      baseId,
      updates: [{ recordId: bulk.id, fields: { version: " 4 " } }],
      autoMerge: true,
    });
    expect((await versionOf("bulk"))?.version).toBe(4);
  });

  it("still refuses text that is not a number", async () => {
    await expect(
      client.bases.createChangeRequest({
        baseId,
        fields: { title: "bad", version: "one" },
        autoMerge: true,
      }),
    ).rejects.toThrow(/must be a number/);
  });

  it("applies to a proposal revised during review", async () => {
    const proposal = await client.bases.createChangeRequest({
      baseId,
      fields: { title: "revised", version: 1 },
      autoMerge: false,
    });
    if (proposal.materialized) throw new Error("Expected a proposal");
    await client.operations.revise({
      operationId: proposal.operations[0].id,
      fields: { title: "revised", version: "7.0" },
    });
    await client.changeRequests.review({ changeRequestIds: [proposal.id], verdict: "approved" });
    await client.changeRequests.merge({ changeRequestIds: [proposal.id] });
    expect((await versionOf("revised"))?.version).toBe(7);
  });

  it("applies to a form submission", async () => {
    const created = await client.nodes.createChangeRequest({
      autoMerge: true,
      operations: [{ kind: "create", nodeType: "form", slug: "number-form", name: "Number form" }],
    });
    const nodeId = created.mergeSummary?.mergedNodeIds?.[0];
    if (!nodeId) throw new Error("Expected a Form node");
    await client.forms.create({
      nodeId,
      targetBaseId: baseId,
      name: "Number form",
      bindings: [
        { inputName: "title", fieldSlug: "title", required: true },
        { inputName: "version", fieldSlug: "version", required: true },
      ],
      share: { isPublic: true, anonymousSubmit: true, submissionMode: "review" },
    });
    await client.forms.submit({ nodeId, values: { title: "from a form", version: "8.0" } });
    expect((await versionOf("from a form"))?.version).toBe(8);
  });
});
