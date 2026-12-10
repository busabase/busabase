import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "../src/db";
import { busabaseBaseFields } from "../src/db/schema";
import { busabaseForms } from "../src/domains/form/schema";
import { busabaseRouter } from "../src/router";

describe("Form input support across configuration and submission", () => {
  let originalCwd = "";
  let dataDir = "";
  let storageDir = "";
  let client: ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
  let baseId = "";
  let formNodeId = "";

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(path.resolve(__dirname, "../../../apps/busabase"));
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-form-policy-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-form-policy-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
    const base = await client.bases.create({
      autoMerge: true,
      slug: "policy-requests",
      name: "Policy requests",
      fields: [
        { slug: "title", name: "Title", type: "text", required: true },
        { slug: "drawing", name: "Drawing", type: "whiteboard" },
        {
          slug: "team",
          name: "Team",
          type: "multiselect",
          options: { choices: [{ id: "alpha", name: "Alpha", color: "blue" }] },
        },
      ],
    });
    baseId = base.id;
    const created = await client.nodes.createChangeRequest({
      autoMerge: true,
      operations: [
        {
          kind: "create",
          nodeType: "form",
          slug: "policy-intake",
          name: "Policy intake",
        },
      ],
    });
    formNodeId = created.mergeSummary?.mergedNodeIds?.[0] ?? "";
    expect(formNodeId).toBeTruthy();
  }, 120_000);

  afterAll(async () => {
    process.chdir(originalCwd);
    await rm(dataDir, { recursive: true, force: true });
    await rm(storageDir, { recursive: true, force: true });
  });

  it("rejects a whiteboard binding before creating the form config", async () => {
    await expect(
      client.forms.create({
        nodeId: formNodeId,
        targetBaseId: baseId,
        name: "Policy intake",
        bindings: [{ inputName: "drawing", fieldSlug: "drawing" }],
      }),
    ).rejects.toMatchObject({ data: { errorCode: "FORM_WHITEBOARD_UNSUPPORTED" } });
    await expect(client.forms.getByNode({ nodeId: formNodeId })).rejects.toThrow(/not found/i);
  });

  it("preserves choice colors and required metadata without exposing unbound definitions", async () => {
    await client.forms.create({
      nodeId: formNodeId,
      targetBaseId: baseId,
      name: "Policy intake",
      bindings: [
        { inputName: "title", fieldSlug: "title" },
        { inputName: "team", fieldSlug: "team" },
      ],
    });
    const form = await client.forms.getByNode({ nodeId: formNodeId });
    expect(form.configurationIssues).toEqual([]);
    expect(form.boundFields.find((field) => field.slug === "title")?.required).toBe(true);
    expect(form.boundFields.find((field) => field.slug === "team")?.choices).toEqual([
      { id: "alpha", name: "Alpha", color: "blue" },
    ]);
    expect(form.boundFields.some((field) => field.slug === "drawing")).toBe(false);
  });

  it("treats an empty multi-value submission as missing when the Form binding is required", async () => {
    await client.forms.update({
      nodeId: formNodeId,
      bindings: [
        { inputName: "title", fieldSlug: "title", required: true },
        { inputName: "team", fieldSlug: "team", required: true },
      ],
    });
    const db = await getDb();
    const select = vi.spyOn(db, "select");
    try {
      await expect(
        client.forms.submit({ nodeId: formNodeId, values: { title: "Missing team", team: [] } }),
      ).rejects.toThrow(/Missing required fields: team/i);
      // Keep the real PGLite queries, counting only the field-support read.
      // Required-value validation stops before record creation's own field reads.
      expect(
        select.mock.calls.filter(
          ([selection]) => selection?.required === busabaseBaseFields.required,
        ),
      ).toHaveLength(1);
    } finally {
      select.mockRestore();
    }
    await client.forms.update({
      nodeId: formNodeId,
      bindings: [
        { inputName: "title", fieldSlug: "title" },
        { inputName: "team", fieldSlug: "team" },
      ],
    });
  });

  it("rejects binding updates and metadata-based node creation with a whiteboard", async () => {
    await expect(
      client.forms.update({
        nodeId: formNodeId,
        bindings: [{ inputName: "drawing", fieldSlug: "drawing" }],
      }),
    ).rejects.toMatchObject({ data: { errorCode: "FORM_WHITEBOARD_UNSUPPORTED" } });
    await expect(
      client.nodes.createChangeRequest({
        autoMerge: true,
        operations: [
          {
            kind: "create",
            nodeType: "form",
            slug: "invalid-board-form",
            name: "Invalid board",
            metadata: {
              targetBaseId: baseId,
              formBindings: [{ inputName: "drawing", fieldSlug: "drawing" }],
            },
          },
        ],
      }),
    ).rejects.toThrow(/whiteboard/i);
  });

  it("reports legacy bindings, blocks submission, and still lets managers restrict sharing", async () => {
    const db = await getDb();
    await db
      .update(busabaseForms)
      .set({
        bindings: [
          { inputName: "title", fieldSlug: "title" },
          { inputName: "drawing", fieldSlug: "drawing" },
        ],
        share: { isPublic: true, anonymousSubmit: true },
      })
      .where(eq(busabaseForms.nodeId, formNodeId));
    const legacy = await client.forms.getByNode({ nodeId: formNodeId });
    expect(legacy.configurationIssues).toEqual(["whiteboard_binding"]);
    await expect(
      client.forms.submit({
        nodeId: formNodeId,
        values: { title: "Should not save", drawing: "not a scene" },
      }),
    ).rejects.toMatchObject({ data: { errorCode: "FORM_WHITEBOARD_UNSUPPORTED" } });
    const restricted = await client.forms.update({
      nodeId: formNodeId,
      name: "Needs repair",
      share: { isPublic: false, anonymousSubmit: false },
    });
    expect(restricted.share.isPublic).toBe(false);
    await client.forms.update({
      nodeId: formNodeId,
      bindings: [{ inputName: "title", fieldSlug: "title" }],
    });
    const repaired = await client.forms.getByNode({ nodeId: formNodeId });
    expect(repaired.configurationIssues).toEqual([]);
    expect(repaired.submissionCount).toBe(0);
  });

  it("refuses a Base whose unbound whiteboard is required", async () => {
    const requiredBase = await client.bases.create({
      autoMerge: true,
      slug: "required-board",
      name: "Required board",
      fields: [
        { slug: "title", name: "Title", type: "text", required: true },
        { slug: "drawing", name: "Drawing", type: "whiteboard", required: true },
      ],
    });
    const created = await client.nodes.createChangeRequest({
      autoMerge: true,
      operations: [
        {
          kind: "create",
          nodeType: "form",
          slug: "required-board-form",
          name: "Required board form",
        },
      ],
    });
    await expect(
      client.forms.create({
        nodeId: created.mergeSummary?.mergedNodeIds?.[0] ?? "",
        targetBaseId: requiredBase.id,
        name: "Required board form",
        bindings: [{ inputName: "title", fieldSlug: "title" }],
      }),
    ).rejects.toMatchObject({ data: { errorCode: "FORM_REQUIRED_WHITEBOARD" } });
  });

  it("blocks an existing form when an unbound whiteboard becomes required", async () => {
    const db = await getDb();
    const before = await client.forms.getByNode({ nodeId: formNodeId });
    expect(before.configurationIssues).toEqual([]);
    await db
      .update(busabaseBaseFields)
      .set({ required: true })
      .where(eq(busabaseBaseFields.slug, "drawing"));
    const blocked = await client.forms.getByNode({ nodeId: formNodeId });
    expect(blocked.configurationIssues).toEqual(["required_whiteboard"]);
    await expect(
      client.forms.submit({ nodeId: formNodeId, values: { title: "Blocked by schema drift" } }),
    ).rejects.toMatchObject({ data: { errorCode: "FORM_REQUIRED_WHITEBOARD" } });
    const restricted = await client.forms.update({
      nodeId: formNodeId,
      share: { isPublic: false, anonymousSubmit: false },
    });
    expect(restricted.share.isPublic).toBe(false);
  });
});
