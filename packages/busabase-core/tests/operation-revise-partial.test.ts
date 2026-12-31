import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { busabaseRouter } from "../src/router";

/**
 * Revising a proposed record with only the fields that change.
 *
 * Seen while recording a demo: an agent proposed an expense claim with 23
 * fields, noticed a typo in the project name and revised the operation with
 * just that one field. The revision became the whole proposal — the other 22
 * values were gone, the call answered 200, and the agent told its user that
 * everything had been recorded.
 */

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

describe("operations.revise — only the fields that change", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let baseId = "";

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-revise-partial-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-revise-partial-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
    const base = await client.bases.create({
      slug: "claims",
      name: "Claims",
      fields: [
        { slug: "claim-no", name: "报销单号", type: "text" },
        { slug: "employee", name: "姓名", type: "text" },
        { slug: "project-name", name: "项目名称", type: "text" },
        { slug: "amount", name: "报销金额", type: "number" },
      ],
      autoMerge: true,
    });
    if ("status" in base) throw new Error("Expected materialized BaseVO");
    baseId = base.id;
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  const claim = { "claim-no": "BX-1", employee: "陈涛", "project-name": "伊犁水保", amount: 860 };

  const proposeCreate = async (fields: Record<string, unknown> = claim) => {
    const proposal = await client.bases.createChangeRequest({
      baseId,
      fields,
      message: "Add a claim",
      autoMerge: false,
    });
    if (proposal.materialized) throw new Error("Expected a pending proposal");
    return { id: proposal.id, operationId: proposal.operations[0]?.id ?? "" };
  };

  const proposeUpdate = async (fields: Record<string, unknown>) => {
    const record = await client.bases.createChangeRequest({
      baseId,
      fields: claim,
      message: "Add a claim",
      autoMerge: true,
    });
    if (!record.materialized) throw new Error("Expected a record");
    const proposal = await client.records.changeRequest({
      operation: "update",
      recordId: record.id,
      fields,
      message: "Change the claim",
      autoMerge: false,
    });
    if (proposal.materialized) throw new Error("Expected a pending proposal");
    return {
      id: proposal.id,
      operationId: proposal.operations[0]?.id ?? "",
      recordId: record.id,
    };
  };

  const payloadOf = async (changeRequestId: string) =>
    (await client.changeRequests.get({ changeRequestId })).operations[0]?.headCommit.payload;

  const land = async (changeRequestId: string) => {
    await client.changeRequests.review({
      changeRequestIds: [changeRequestId],
      verdict: "approved",
    });
    const { results } = await client.changeRequests.merge({ changeRequestIds: [changeRequestId] });
    expect(results[0]).toMatchObject({ ok: true, status: "merged" });
    const merged = await client.changeRequests.get({ changeRequestId });
    return merged.record?.headCommit.payload ?? merged.operations[0]?.headCommit.payload;
  };

  it("keeps the rest of a proposed new record", async () => {
    const { id, operationId } = await proposeCreate();
    const revised = await client.operations.revise({
      operationId,
      fields: { "project-name": "伊犁水土保持" },
    });
    const expected = { ...claim, "project-name": "伊犁水土保持" };
    expect(revised.operations[0]?.headCommit.payload).toMatchObject(expected);
    expect(await land(id)).toMatchObject(expected);
  });

  it("keeps the other proposed changes of an update", async () => {
    const { id, operationId, recordId } = await proposeUpdate({ employee: "李娜", amount: 900 });
    await client.operations.revise({ operationId, fields: { amount: 910 } });
    expect(await payloadOf(id)).toEqual({ employee: "李娜", amount: 910 });
    await land(id);
    const record = await client.records.get({ recordId });
    expect(record.headCommit.payload).toMatchObject({
      employee: "李娜",
      amount: 910,
      "project-name": claim["project-name"],
    });
  });

  it("clears a value with null and keeps the rest", async () => {
    const { id, operationId } = await proposeCreate();
    await client.operations.revise({ operationId, fields: { "project-name": null } });
    expect(await payloadOf(id)).toEqual({ ...claim, "project-name": null });
  });

  it("finds a field by its display name or id, as other record writes do", async () => {
    const base = await client.bases.get({ baseId });
    const amountId = base.fields.find((field) => field.slug === "amount")?.id ?? "";
    const { id, operationId } = await proposeCreate();
    await client.operations.revise({
      operationId,
      fields: { 项目名称: "伊犁水土保持", [amountId]: "870" },
    });
    expect(await payloadOf(id)).toEqual({
      ...claim,
      "project-name": "伊犁水土保持",
      amount: 870,
    });
  });

  it("refuses a revision that names no field of the Base and leaves the proposal alone", async () => {
    const { id, operationId } = await proposeCreate();
    await expect(
      client.operations.revise({ operationId, fields: { "projct-name": "x" } }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await payloadOf(id)).toEqual(claim);
  });

  it("takes a field out of the proposal only when asked to", async () => {
    const { id, operationId, recordId } = await proposeUpdate({ employee: "李娜", amount: 900 });
    await client.operations.revise({ operationId, fields: {}, removeFields: ["姓名"] });
    expect(await payloadOf(id)).toEqual({ amount: 900 });
    await land(id);
    const record = await client.records.get({ recordId });
    expect(record.headCommit.payload).toMatchObject({ employee: claim.employee, amount: 900 });
  });

  it("refuses to take out a field the proposal does not have, or everything", async () => {
    const { id, operationId } = await proposeUpdate({ amount: 900 });
    for (const input of [
      { fields: {}, removeFields: ["employee"] },
      { fields: {}, removeFields: ["amount"] },
      { fields: { amount: 1 }, removeFields: ["amount"] },
    ]) {
      await expect(client.operations.revise({ operationId, ...input })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    }
    expect(await payloadOf(id)).toEqual({ amount: 900 });
  });

  it("keeps both when two revisions arrive together, or refuses the later one", async () => {
    const { id, operationId } = await proposeCreate();
    const outcomes = await Promise.allSettled([
      client.operations.revise({ operationId, fields: { employee: "李娜" } }),
      client.operations.revise({ operationId, fields: { amount: 900 } }),
    ]);
    const payload = await payloadOf(id);
    const expected = {
      ...claim,
      ...(outcomes[0].status === "fulfilled" ? { employee: "李娜" } : {}),
      ...(outcomes[1].status === "fulfilled" ? { amount: 900 } : {}),
    };
    expect(outcomes.some((outcome) => outcome.status === "fulfilled")).toBe(true);
    expect(payload).toEqual(expected);
  });

  it("still takes the whole payload for an operation that is not a record write", async () => {
    const proposal = await client.nodes.createChangeRequest({
      autoMerge: false,
      message: "Add a folder",
      operations: [
        { kind: "create", nodeType: "folder", slug: "claims-2027", name: "Claims 2027" },
      ],
    });
    if (proposal.materialized) throw new Error("Expected a pending proposal");
    const operation = proposal.operations[0];
    if (!operation) throw new Error("Expected an operation");
    const { description: _description, ...rest } = operation.headCommit.payload;
    const next = { ...rest, name: "Claims of 2027" };
    const revised = await client.operations.revise({ operationId: operation.id, fields: next });
    expect(revised.operations[0]?.headCommit.payload).toEqual(next);
    await expect(
      client.operations.revise({
        operationId: operation.id,
        fields: next,
        removeFields: ["name"],
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
