import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { busabaseRouter } from "../src/router";

/**
 * A conversion can wait for review while somebody deletes the column. Merging it
 * then used to report success and rewrite a column nobody can see.
 */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");

describe("mergeBaseConvertField — the field was removed while the change waited", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-gone-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-gone-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses the merge in words a reader understands and leaves the change waiting", async () => {
    const base = await client.bases.create({
      slug: "repairs",
      name: "Repairs",
      fields: [
        { slug: "title", name: "Title", type: "text", required: true, options: {} },
        { slug: "urgent", name: "Urgent", type: "text", required: false, options: {} },
      ],
      autoMerge: true,
    });
    const fieldId = base.fields.find((field) => field.slug === "urgent")?.id ?? "";

    const conversion = await client.bases.fieldChangeRequest({
      operation: "convert",
      baseId: base.id,
      fieldId,
      newType: "checkbox",
      autoMerge: false,
    });
    await client.changeRequests.review({
      changeRequestIds: [conversion.id],
      verdict: "approved",
    });
    const removal = await client.bases.fieldChangeRequest({
      operation: "delete",
      baseId: base.id,
      fieldId,
      autoMerge: false,
    });
    await client.changeRequests.review({ changeRequestIds: [removal.id], verdict: "approved" });
    await client.changeRequests.merge({ changeRequestIds: [removal.id] });

    const [result] = (await client.changeRequests.merge({ changeRequestIds: [conversion.id] }))
      .results;

    expect(result?.ok).toBe(false);
    expect(result?.error).toBe("This field is no longer in the table, so it can't be converted.");
    const after = await client.changeRequests.get({ changeRequestId: conversion.id });
    expect(after?.status).toBe("approved");
  });
});
