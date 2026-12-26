import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { PACKAGE_FORMAT } from "busabase-contract/domains/package/types";
import { applyInstall } from "busabase-package/apply";
import type { PackageClient } from "busabase-package/client";
import { collectPackageTree, findSourceNode } from "busabase-package/collect";
import { readPackageTree } from "busabase-package/layout-read";
import { renderPackageTree } from "busabase-package/layout-write";
import { buildInstallPlan, resolveTargetState } from "busabase-package/plan";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runWithBusabaseContext } from "../src/context";
import { isAnonymousProcedureAllowed } from "../src/logic/anonymous-allowlist";
import { busabaseRouter } from "../src/router";

/**
 * A `skill` column's custom prompts against a real PGLite database. They share
 * the field's `options` bag with every other setting, so most of this is about
 * them neither leaking out of it nor being lost in it.
 */

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

const MIGRATIONS_CWD = path.resolve(__dirname, "../../../apps/busabase");
const SPACE = "space_field_agent_prompts";
const SECRET = "Walk the acceptance list";

const PROMPTS = [
  {
    key: "run-acceptance",
    intent: "read-only" as const,
    label: { en: "Run acceptance", "zh-CN": "跑一遍验收" },
    body: { en: `${SECRET} and report.`, "zh-CN": "照验收清单跑一遍，写出结果。" },
  },
  { key: "update-steps", label: "Update the steps", body: "Update SKILL.md." },
];

describe("skill field custom agent prompts", () => {
  let dataDir = "";
  let storageDir = "";
  let originalCwd = "";
  let client: Client;
  let baseId = "";
  let nodeId = "";
  let fieldId = "";

  const inSpace = <T>(
    fn: () => Promise<T>,
    context: { actorId?: string; isSpaceManager?: boolean; spaceId?: string } = {},
  ): Promise<T> => runWithBusabaseContext({ spaceId: SPACE, ...context }, fn);
  const asManager = <T>(fn: () => Promise<T>, spaceId = SPACE): Promise<T> =>
    inSpace(fn, { actorId: "alice", isSpaceManager: true, spaceId });

  const read = async () =>
    (await asManager(() => client.bases.getFieldAgentPrompts({ baseId, fieldId }))).agentPrompts;
  const write = (agentPrompts: typeof PROMPTS | null) =>
    asManager(() => client.bases.updateFieldAgentPrompts({ baseId, fieldId, agentPrompts }));
  const field = async () => {
    const base = await asManager(() => client.bases.get({ baseId }));
    const found = base.fields.find((item) => item.id === fieldId);
    if (!found) throw new Error("playbook field missing");
    return found;
  };

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(MIGRATIONS_CWD);
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-field-prompts-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-field-prompts-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);

    const base = await asManager(() =>
      client.bases.create({
        slug: "clients",
        name: "Clients",
        fields: [
          { slug: "title", name: "Title", type: "text", required: true },
          { slug: "playbook", name: "Playbook", type: "skill" },
        ],
        autoMerge: true,
      }),
    );
    if ("status" in base) throw new Error("Expected materialized BaseVO");
    baseId = base.id;
    nodeId = base.nodeId;
    fieldId = base.fields.find((item) => item.slug === "playbook")?.id ?? "";
  });

  afterAll(async () => {
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    if (originalCwd) process.chdir(originalCwd);
    for (const dir of [dataDir, storageDir]) {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  it("starts empty, replaces the whole list, and clears", async () => {
    expect(await read()).toBeNull();
    await write(PROMPTS);
    expect(await read()).toEqual(PROMPTS);
    await write([PROMPTS[1]]);
    expect((await read())?.map((prompt) => prompt.key)).toEqual(["update-steps"]);
    await write(null);
    expect(await read()).toBeNull();
  });

  it("keeps the column's prompts apart from the Base's own", async () => {
    await write(PROMPTS);
    expect(
      (await asManager(() => client.nodes.getAgentPrompts({ nodeId }))).agentPrompts,
    ).toBeNull();
  });

  // Fields ride on every record and reach anonymous visitors of a shared Base.
  it("never rides along on a Base, a record, a change request or the audit log", async () => {
    await write(PROMPTS);
    await asManager(() =>
      client.bases.createChangeRequest({ baseId, fields: { title: "Acme" }, autoMerge: true }),
    );
    const pendingDelete = await asManager(() =>
      client.bases.fieldChangeRequest({ operation: "delete", baseId, fieldId, autoMerge: false }),
    );
    const seen = await asManager(async () => [
      await client.bases.list({}),
      await client.bases.get({ baseId }),
      await client.records.listPage({ baseId }),
      await client.changeRequests.get({ changeRequestId: pendingDelete.id }),
      await client.auditEvents.list({}),
    ]);
    for (const result of seen) expect(JSON.stringify(result)).not.toContain(SECRET);
    await asManager(() => client.changeRequests.close({ changeRequestId: pendingDelete.id }));
  });

  it("is closed to anonymous visitors", () => {
    expect(isAnonymousProcedureAllowed(["bases", "get"])).toBe(true);
    expect(isAnonymousProcedureAllowed(["bases", "getFieldAgentPrompts"])).toBe(false);
    expect(isAnonymousProcedureAllowed(["bases", "updateFieldAgentPrompts"])).toBe(false);
  });

  it("survives a column edit that replaces its options, and leaves the options alone", async () => {
    await asManager(() =>
      client.bases.fieldChangeRequest({
        operation: "update",
        baseId,
        fieldId,
        patch: {
          help: { description: "How we deliver" },
          options: { attachment: { maxFiles: 9 } },
        },
        autoMerge: true,
      }),
    );
    await write(PROMPTS);
    await asManager(() =>
      client.bases.fieldChangeRequest({
        operation: "update",
        baseId,
        fieldId,
        patch: { name: "Delivery skill", options: { attachment: { maxFiles: 5 } } },
        autoMerge: true,
      }),
    );
    expect(await read()).toEqual(PROMPTS);
    await write(null);
    expect((await field()).options).toEqual({
      attachment: { maxFiles: 5 },
      help: { description: "How we deliver" },
    });
  });

  it("comes back after skill → drive → skill, and is refused while it is a drive", async () => {
    await write(PROMPTS);
    const convert = (newType: "drive" | "skill") =>
      asManager(() =>
        client.bases.fieldChangeRequest({
          operation: "convert",
          baseId,
          fieldId,
          newType,
          autoMerge: true,
        }),
      );
    await convert("drive");
    expect((await field()).type).toBe("drive");
    await expect(read()).rejects.toThrow(/Only skill fields/);
    await expect(write(null)).rejects.toThrow(/Only skill fields/);
    await convert("skill");
    expect(await read()).toEqual(PROMPTS);
  });

  it("comes back with a deleted field that is restored", async () => {
    await write(PROMPTS);
    for (const operation of ["delete", "restore"] as const) {
      await asManager(() =>
        client.bases.fieldChangeRequest({ operation, baseId, fieldId, autoMerge: true }),
      );
    }
    expect(await read()).toEqual(PROMPTS);
  });

  it("lets a plain member read what it will not let them write", async () => {
    await write(PROMPTS);
    const bob = { actorId: "bob", isSpaceManager: false };
    await expect(
      inSpace(
        () => client.bases.updateFieldAgentPrompts({ baseId, fieldId, agentPrompts: null }),
        bob,
      ),
    ).rejects.toThrow(/Requires write access/);
    const seen = await inSpace(() => client.bases.getFieldAgentPrompts({ baseId, fieldId }), bob);
    expect(seen.agentPrompts).toEqual(PROMPTS);
  });

  it("rejects a malformed list, a field of another Base, and another space", async () => {
    await expect(write([PROMPTS[0], PROMPTS[0]])).rejects.toThrow();
    await expect(
      asManager(() => client.bases.getFieldAgentPrompts({ baseId, fieldId: "bsf_elsewhere" })),
    ).rejects.toThrow(/Field not found/);
    await expect(
      asManager(() => client.bases.getFieldAgentPrompts({ baseId, fieldId }), "space_other"),
    ).rejects.toThrow(/not found/i);
  });

  it("travels in an exported package and installs into another space", async () => {
    await write(PROMPTS);
    const pkg = client as unknown as PackageClient;
    const target = "space_field_agent_prompts_target";
    const warnings: string[] = [];
    const nodes = await asManager(() => client.nodes.list({}));
    const tree = await asManager(() =>
      collectPackageTree(pkg, findSourceNode(nodes, nodeId), {
        manifest: { format: PACKAGE_FORMAT, name: "delivery", description: "", tags: [] },
        warn: (message) => warnings.push(message),
        baseUrl: "http://localhost",
      }),
    );
    // Through the files on disk: an unlisted key is dropped there without a word.
    const parsed = readPackageTree(renderPackageTree(tree));
    await asManager(async () => {
      const state = await resolveTargetState(pkg, parsed.manifest.name);
      const result = await applyInstall(pkg, buildInstallPlan(parsed, state), { autoMerge: true });
      warnings.push(...result.warnings);
      const installed = (await client.bases.list({}))
        .flatMap((base) => base.fields)
        .find((item) => item.slug === "playbook");
      if (!installed) throw new Error("the skill field did not install");
      const copied = await client.bases.getFieldAgentPrompts({
        baseId: installed.baseId,
        fieldId: installed.id,
      });
      expect(copied.agentPrompts).toEqual(PROMPTS);
    }, target);
    expect(warnings.filter((warning) => /prompt/i.test(warning))).toEqual([]);
  });
});
