import { PACKAGE_FORMAT } from "busabase-contract/domains/package/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyInstall,
  batchIdempotencyKey,
  getInstallFailureDetails,
  RECORD_BATCH_SIZE,
  toApiFieldOptions,
} from "./apply";
import type { PackageClient } from "./client";
import { buildInstallPlan } from "./plan";
import type { PackageBaseNode, PackageTree } from "./tree";

/** Every payload the CLI sends, so a test can assert on what actually crosses the wire. */
interface Call {
  method: string;
  input: unknown;
}

interface FakeServer {
  calls: Call[];
  client: PackageClient;
}

/**
 * A fake standing in for the typed oRPC client. It records every call and returns the
 * minimum shape each pass reads, so the five passes can be exercised without a server.
 */
const createFakeServer = (): FakeServer => {
  const calls: Call[] = [];
  let nodeSeq = 0;
  let baseSeq = 0;
  let fieldSeq = 0;
  let crSeq = 0;
  let recordSeq = 0;
  /** baseId → fields, so `createField` can return the whole base like the real API does. */
  const fieldsByBase = new Map<string, { id: string; slug: string }[]>();
  /** changeRequestId → the record count it proposes, for the merge response. */
  const bulkSizes = new Map<string, number>();

  const record = (method: string, input: unknown) => calls.push({ method, input });
  let assetSeq = 0;

  const client = {
    assets: {
      // The real endpoint hands back a presigned URL; the harness stubs `fetch`
      // for the PUT (see stubUploadFetch) so the whole three-step upload runs.
      createUploadUrl: async (input: unknown) => {
        record("assets.createUploadUrl", input);
        return {
          uploadUrl: "https://storage.example/put",
          storageKey: `key_${assetSeq + 1}`,
          publicUrl: "https://storage.example/get",
          expiresIn: 900,
        };
      },
      confirm: async (input: unknown) => {
        record("assets.confirm", input);
        return {
          success: true as const,
          attachmentId: `att_${++assetSeq}`,
          assetId: `ast_new_${assetSeq}`,
          storageKey: `key_${assetSeq}`,
          publicUrl: "https://storage.example/get",
        };
      },
    },
    nodes: {
      list: async () => [],
      createChangeRequest: async (input: unknown) => {
        record("nodes.createChangeRequest", input);
        nodeSeq++;
        return { id: `crq_${++crSeq}`, operations: [{ nodeId: `nod_${nodeSeq}` }] };
      },
      updateAgentPrompts: async (input: unknown) => {
        record("nodes.updateAgentPrompts", input);
        const typed = input as { nodeId: string; agentPrompts: unknown };
        return { nodeId: typed.nodeId, agentPrompts: typed.agentPrompts };
      },
    },
    bases: {
      list: async () => [],
      create: async (input: unknown) => {
        record("bases.create", input);
        const baseId = `bse_${++baseSeq}`;
        const typed = input as { fields?: { slug: string }[] };
        const fields = (typed.fields ?? []).map((field) => ({
          id: `bsf_${++fieldSeq}`,
          slug: field.slug,
        }));
        fieldsByBase.set(baseId, fields);
        return { materialized: true as const, id: baseId, nodeId: `nod_base_${baseSeq}`, fields };
      },
      createField: async (input: unknown) => {
        record("bases.createField", input);
        const typed = input as { baseId: string; slug: string };
        const fields = fieldsByBase.get(typed.baseId) ?? [];
        fields.push({ id: `bsf_${++fieldSeq}`, slug: typed.slug });
        fieldsByBase.set(typed.baseId, fields);
        return { id: typed.baseId, fields };
      },
      fieldChangeRequest: async (input: unknown) => {
        record(`bases.fieldChangeRequest:${(input as { operation: string }).operation}`, input);
        // `status` matters now: pass 3 asks for the field patch with
        // `autoMerge: true` and refuses to continue unless it really came back
        // merged, so a stub without a status would look like a failed wiring.
        return { id: `crq_${++crSeq}`, status: "merged" };
      },
      createBulkChangeRequest: async (input: unknown) => {
        record("bases.createBulkChangeRequest", input);
        const id = `crq_${++crSeq}`;
        bulkSizes.set(id, (input as { records: unknown[] }).records.length);
        return { id };
      },
    },
    records: {
      changeRequest: async (input: unknown) => {
        record(`records.changeRequest:${(input as { operation: string }).operation}`, input);
        return { id: `crq_${++crSeq}` };
      },
    },
    views: {
      changeRequest: async (input: unknown) => {
        record(`views.changeRequest:${(input as { operation: string }).operation}`, input);
        // Install asks for views outright (`autoMerge: true`) and refuses a
        // pending one, so answer the way a server with write access does.
        return {
          id: `crq_${++crSeq}`,
          materialized: (input as { autoMerge?: boolean }).autoMerge === true,
        };
      },
    },
    fileTrees: {
      create: async (input: unknown) => {
        record("fileTrees.create", input);
        return { materialized: true as const, node: { id: `nod_${++nodeSeq}` } };
      },
    },
    docs: {
      create: async (input: unknown) => {
        record("docs.create", input);
        return { materialized: true as const, node: { id: `nod_${++nodeSeq}` } };
      },
    },
    changeRequests: {
      review: async (input: unknown) => {
        record("changeRequests.review", input);
        const [changeRequestId] = (input as { changeRequestIds: string[] }).changeRequestIds;
        return {
          results: [
            {
              changeRequestId,
              ok: true as const,
              status: "approved",
              changeRequest: { id: changeRequestId, status: "approved" },
            },
          ],
        };
      },
      merge: async (input: unknown) => {
        record("changeRequests.merge", input);
        const [changeRequestId] = (input as { changeRequestIds: string[] }).changeRequestIds;
        const size = bulkSizes.get(changeRequestId) ?? 0;
        return {
          results: [
            {
              changeRequestId,
              ok: true as const,
              status: "merged",
              changeRequest: {
                operations: Array.from({ length: size }, (_, index) => ({
                  operation: "record_create",
                  position: index,
                  mergedRecordId: `rec_new_${++recordSeq}`,
                })),
              },
              record: null,
              view: null,
            },
          ],
        };
      },
    },
  };
  return { calls, client: client as unknown as PackageClient };
};

const relationBase = (
  slug: string,
  targetBaseSlug: string,
  inverseFieldSlug: string,
): PackageBaseNode => ({
  type: "base",
  slug,
  name: slug,
  description: "",
  position: 0,
  base: {
    name: slug,
    description: "",
    position: 0,
    fields: [
      { slug: "title", name: "Title", type: "text", required: true, position: 0, options: {} },
      {
        slug: "link",
        name: "Link",
        type: "relation",
        required: false,
        position: 1,
        options: { multiple: true, targetBaseSlug, inverseFieldSlug },
      },
    ],
    views: [],
  },
  records: [],
});

const plainBase = (slug: string): PackageBaseNode => ({
  type: "base",
  slug,
  name: slug,
  description: "",
  position: 0,
  base: {
    name: slug,
    description: "",
    position: 0,
    fields: [
      { slug: "title", name: "Title", type: "text", required: true, position: 0, options: {} },
    ],
    views: [],
  },
  records: [],
});

const requiredRelationBase = (slug: string, targetBaseSlug: string): PackageBaseNode => {
  const base = relationBase(slug, targetBaseSlug, "inverse");
  const relation = base.base.fields.find((field) => field.slug === "link");
  if (relation) {
    relation.required = true;
    relation.options = { multiple: false, targetBaseSlug };
  }
  return base;
};

const planFor = (nodes: PackageTree["nodes"], assets?: PackageTree["assets"]) =>
  buildInstallPlan(
    {
      manifest: { format: PACKAGE_FORMAT, name: "my-package", description: "", tags: [] },
      nodes,
      assets,
    },
    { targetFolder: undefined, existingNodeSlugsByType: new Map() },
  );

describe("independent installation targets", () => {
  it("writes the Unicode name without using it as the node slug", async () => {
    const { calls, client } = createFakeServer();
    const plan = planFor([]);
    plan.targetFolderSlug = "f-example";
    plan.newFolder = { slug: "f-example", name: "チームの受信箱 📬" };
    await applyInstall(client, plan, { autoMerge: true });
    expect(calls[0]?.input).toMatchObject({
      operations: [{ nodeType: "folder", slug: "f-example", name: "チームの受信箱 📬" }],
    });
  });

  it("refuses a forged new-folder reuse before any dependency is called", async () => {
    const { calls, client } = createFakeServer();
    const plan = planFor([]);
    plan.newFolder = { slug: plan.targetFolderSlug, name: "New copy" };
    plan.existingTargetFolderNodeId = "nod_existing";
    await expect(applyInstall(client, plan, { autoMerge: true })).rejects.toThrow(
      "new installation target is invalid",
    );
    expect(calls).toEqual([]);
  });

  it("refuses a forged invalid slug before an upload or mutation", async () => {
    const { calls, client } = createFakeServer();
    const plan = planFor([]);
    plan.targetFolderSlug = "工作台";
    await expect(applyInstall(client, plan, { autoMerge: true })).rejects.toThrow(
      "target folder slug",
    );
    expect(calls).toEqual([]);
  });
});

describe("the views a package ships", () => {
  const withViews = (slug: string, viewSlugs: string[]): PackageBaseNode => {
    const node = plainBase(slug);
    node.base.views = viewSlugs.map((viewSlug) => ({
      slug: viewSlug,
      name: viewSlug,
      description: "",
      type: "table",
      config: { filters: [], sorts: [] },
    }));
    return node;
  };

  it("creates the Base without its default Grid view, then the package's views in order", async () => {
    const { calls, client } = createFakeServer();
    const result = await applyInstall(client, planFor([withViews("deals", ["board", "won"])]), {
      autoMerge: true,
    });
    expect(result.created.views).toBe(2);
    const create = calls.find((call) => call.method === "bases.create");
    expect(create?.input).toMatchObject({ slug: "deals", defaultView: false });
    expect(
      calls
        .filter((call) => call.method === "views.changeRequest:create")
        .map((call) => (call.input as { slug: string }).slug),
    ).toEqual(["board", "won"]);
  });

  it("leaves the default Grid view to the server when the package ships no views", async () => {
    const { calls, client } = createFakeServer();
    await applyInstall(client, planFor([plainBase("notes")]), { autoMerge: true });
    const create = calls.find((call) => call.method === "bases.create");
    expect(create?.input).not.toHaveProperty("defaultView");
    expect(calls.some((call) => call.method.startsWith("views."))).toBe(false);
  });
});

describe("target folder", () => {
  it("reuses an existing workspace root instead of creating a second root folder", async () => {
    const { calls, client } = createFakeServer();
    const plan = buildInstallPlan(
      {
        manifest: { format: PACKAGE_FORMAT, name: "root", description: "", tags: [] },
        nodes: [
          { type: "doc", slug: "guide", name: "Guide", description: "", position: 0, body: "" },
        ],
      },
      {
        targetFolder: {
          id: "nod_root",
          slug: "root",
          type: "folder",
          children: [],
        },
        existingNodeSlugsByType: new Map([["folder", new Set(["root"])]]),
      },
    );

    const result = await applyInstall(client, plan, { autoMerge: true });

    expect(result.targetFolderNodeId).toBe("nod_root");
    expect(result.created.folders).toBe(0);
    expect(calls.some((call) => call.method === "nodes.createChangeRequest")).toBe(false);
    const docCreate = calls.find((call) => call.method === "docs.create");
    expect((docCreate?.input as { parentNodeId: string }).parentNodeId).toBe("nod_root");
  });
});

describe("the prompts a package carries", () => {
  const PROMPTS = [
    {
      key: "log-visit",
      label: "Log a customer visit",
      body: "Read the `crm` skill in this folder, then add a visit to {target}.",
    },
  ];

  it("writes them onto the node it just created", async () => {
    const { calls, client } = createFakeServer();
    const base = plainBase("contacts");
    const result = await applyInstall(client, planFor([{ ...base, agentPrompts: PROMPTS }]), {
      autoMerge: true,
    });

    const call = calls.find((entry) => entry.method === "nodes.updateAgentPrompts");
    expect(call?.input).toEqual({ nodeId: "nod_base_1", agentPrompts: PROMPTS });
    expect(result.warnings).toEqual([]);
  });

  it("says nothing at all for a package that carries none — the shape every package had", async () => {
    const { calls, client } = createFakeServer();
    await applyInstall(client, planFor([plainBase("contacts")]), { autoMerge: true });

    expect(calls.some((entry) => entry.method === "nodes.updateAgentPrompts")).toBe(false);
  });

  it("warns instead of failing when the node is still a pending change request", async () => {
    const { calls, client } = createFakeServer();
    // Review-first: `docs.create` answers with a change request, so there is no
    // node id to hang prompts on until a human merges it.
    const pendingClient = {
      ...client,
      docs: {
        create: async () => ({ materialized: false as const, id: "crq_pending" }),
      },
    } as unknown as PackageClient;

    const result = await applyInstall(
      pendingClient,
      planFor([
        {
          type: "doc",
          slug: "guide",
          name: "Guide",
          description: "",
          position: 0,
          body: "",
          agentPrompts: PROMPTS,
        },
      ]),
      { autoMerge: false },
    );

    expect(calls.some((entry) => entry.method === "nodes.updateAgentPrompts")).toBe(false);
    expect(result.warnings.join("\n")).toContain("set-agent-prompts");
  });

  it("warns instead of failing when the server refuses the write", async () => {
    const { client } = createFakeServer();
    const refusing = {
      ...client,
      nodes: {
        ...client.nodes,
        updateAgentPrompts: async () => {
          throw new Error("no such route");
        },
      },
    } as unknown as PackageClient;

    const base = plainBase("contacts");
    const result = await applyInstall(refusing, planFor([{ ...base, agentPrompts: PROMPTS }]), {
      autoMerge: true,
    });

    expect(result.created.bases).toBe(1);
    expect(result.warnings.join("\n")).toContain("no such route");
  });
});

describe("content/_folder.json — the install folder itself", () => {
  const PROMPTS = [{ key: "run-weekly", label: "Run this week's review", body: "Run it." }];
  const treeWithRootFolder = (): PackageTree => ({
    manifest: {
      format: PACKAGE_FORMAT,
      name: "my-package",
      description: "From manifest",
      tags: [],
    },
    nodes: [plainBase("contacts")],
    rootFolder: { name: "My Desk", description: "From _folder.json", agentPrompts: PROMPTS },
  });

  it("names, describes and prompts the folder it creates", async () => {
    const { calls, client } = createFakeServer();
    const plan = buildInstallPlan(treeWithRootFolder(), {
      targetFolder: undefined,
      existingNodeSlugsByType: new Map(),
    });
    const result = await applyInstall(client, plan, { autoMerge: true });

    expect(calls[0]?.input).toMatchObject({
      operations: [
        {
          nodeType: "folder",
          slug: "my-package",
          name: "My Desk",
          description: "From _folder.json",
        },
      ],
    });
    const promptCalls = calls.filter((entry) => entry.method === "nodes.updateAgentPrompts");
    expect(promptCalls.map((entry) => entry.input)).toContainEqual({
      nodeId: result.targetFolderNodeId,
      agentPrompts: PROMPTS,
    });
    expect(result.warnings).toEqual([]);
  });

  it("keeps a name the user typed for the new folder", () => {
    const plan = buildInstallPlan(
      treeWithRootFolder(),
      { targetFolder: undefined, existingNodeSlugsByType: new Map() },
      { newFolder: { slug: "f-example", name: "Their name" } },
    );
    expect(plan.newFolder?.name).toBe("Their name");
    const defaulted = buildInstallPlan(
      treeWithRootFolder(),
      { targetFolder: undefined, existingNodeSlugsByType: new Map() },
      { newFolder: { slug: "f-example" } },
    );
    expect(defaulted.newFolder?.name).toBe("My Desk");
  });

  it("leaves the prompts of a folder the user already had alone", async () => {
    const { calls, client } = createFakeServer();
    const plan = buildInstallPlan(treeWithRootFolder(), {
      targetFolder: { id: "nod_theirs", slug: "my-package", type: "folder", children: [] },
      existingNodeSlugsByType: new Map([["folder", new Set(["my-package"])]]),
    });
    await applyInstall(client, plan, { autoMerge: true });

    const promptTargets = calls
      .filter((entry) => entry.method === "nodes.updateAgentPrompts")
      .map((entry) => (entry.input as { nodeId: string }).nodeId);
    expect(promptTargets).not.toContain("nod_theirs");
  });

  it("falls back to the manifest when the package has no _folder.json", async () => {
    const { calls, client } = createFakeServer();
    const { rootFolder: _omit, ...tree } = treeWithRootFolder();
    const plan = buildInstallPlan(tree, {
      targetFolder: undefined,
      existingNodeSlugsByType: new Map(),
    });
    await applyInstall(client, plan, { autoMerge: true });

    expect(calls[0]?.input).toMatchObject({
      operations: [{ nodeType: "folder", name: "my-package", description: "From manifest" }],
    });
    expect(calls.some((entry) => entry.method === "nodes.updateAgentPrompts")).toBe(false);
  });
});

describe("partial install diagnostics", () => {
  it("names the failed pass and the resources created before a runtime error", async () => {
    const { client } = createFakeServer();
    const failure = Object.assign(new Error("simulated field failure"), {
      code: "FORBIDDEN",
      status: 403,
    });
    client.bases.createField = async () => {
      throw failure;
    };

    const caught = await applyInstall(
      client,
      planFor([relationBase("contacts", "companies", "inverse")]),
      {
        autoMerge: true,
      },
    ).catch((error: unknown) => error);
    expect(caught).toMatchObject({ code: "FORBIDDEN", status: 403 });
    expect((caught as Error).message).toMatch(
      /Install stopped during Pass 2\/5.*1 folders, 1 bases.*Target folder: my-package.*simulated field failure/s,
    );
  });

  it("attaches the same facts structurally, for a host that reports over RPC", async () => {
    const { client } = createFakeServer();
    client.bases.createField = async () => {
      throw new Error("simulated field failure");
    };

    const caught = await applyInstall(
      client,
      planFor([relationBase("contacts", "companies", "inverse")]),
      { autoMerge: true },
    ).catch((error: unknown) => error);

    // Prose is enough for the CLI, which prints the message in its own process.
    // A host answering over RPC has to decide whether the workspace changed
    // without parsing an English sentence to find out.
    expect(getInstallFailureDetails(caught)).toEqual({
      phase: "Pass 2/5 (relation and AI fields)",
      targetFolderSlug: "my-package",
      created: { folders: 1, docs: 0, bases: 1, views: 0, records: 0, fileTreeNodes: 0, files: 0 },
      pendingChangeRequests: 0,
    });
  });

  it("reports no diagnostics for an error that is not an install failure", () => {
    expect(getInstallFailureDetails(new Error("unrelated"))).toBeUndefined();
    expect(getInstallFailureDetails(undefined)).toBeUndefined();
  });

  it("moves what it created to Trash, so a failure does not leave the space dirty", async () => {
    // A real failure left 2,903 records and dozens of Bases behind with no way
    // to clean them up, and those leftovers then collide with the next attempt
    // at the same package. Deleting the target folder takes the whole subtree.
    const { calls, client } = createFakeServer();
    client.bases.createField = async () => {
      throw new Error("simulated field failure");
    };

    const caught = await applyInstall(
      client,
      planFor([relationBase("contacts", "companies", "inverse")]),
      { autoMerge: true },
    ).catch((error: unknown) => error);

    expect((caught as Error).message).toContain("Rolled back");
    const deletes = calls.filter(
      (call) =>
        call.method === "nodes.createChangeRequest" &&
        JSON.stringify(call.input).includes('"kind":"delete"'),
    );
    expect(deletes).toHaveLength(1);
    expect(JSON.stringify(deletes[0].input)).toContain('"autoMerge":true');
  });

  it("leaves everything in place under --no-rollback", async () => {
    const { calls, client } = createFakeServer();
    client.bases.createField = async () => {
      throw new Error("simulated field failure");
    };

    const caught = await applyInstall(
      client,
      planFor([relationBase("contacts", "companies", "inverse")]),
      { autoMerge: true, rollbackOnFailure: false },
    ).catch((error: unknown) => error);

    expect((caught as Error).message).toContain("--no-rollback");
    expect(
      calls.filter((call) => JSON.stringify(call.input).includes('"kind":"delete"')),
    ).toHaveLength(0);
  });

  it("does not delete anything when installing into a folder that already existed", async () => {
    // The new nodes sit among the user's own and cannot be told apart safely
    // here — say so rather than guess, because deleting the wrong thing is far
    // worse than leaving a mess.
    const { calls, client } = createFakeServer();
    client.bases.createField = async () => {
      throw new Error("simulated field failure");
    };
    const plan = {
      ...planFor([relationBase("contacts", "companies", "inverse")]),
      existingTargetFolderNodeId: "nod_users_own_folder",
    };

    const caught = await applyInstall(client, plan, { autoMerge: true }).catch(
      (error: unknown) => error,
    );

    expect((caught as Error).message).toContain("cannot be told apart safely");
    expect(
      calls.filter((call) => JSON.stringify(call.input).includes('"kind":"delete"')),
    ).toHaveLength(0);
  });
});

describe("package-only option keys never reach the API", () => {
  it("strips inverseFieldSlug and ai.sourceFieldSlugs from every payload", async () => {
    const { calls, client } = createFakeServer();
    const plan = planFor([relationBase("a", "b", "link"), relationBase("b", "a", "link")]);
    await applyInstall(client, plan, { autoMerge: true });

    const serialized = JSON.stringify(calls);
    expect(serialized).not.toContain("inverseFieldSlug");
    expect(serialized).not.toContain("sourceFieldSlugs");
    // The native alias, by contrast, is exactly what the server expects.
    expect(serialized).toContain("targetBaseSlug");
  });

  it("strips them from an AI field's options too", async () => {
    const { calls, client } = createFakeServer();
    const node: PackageBaseNode = {
      type: "base",
      slug: "posts",
      name: "posts",
      description: "",
      position: 0,
      base: {
        name: "posts",
        description: "",
        position: 0,
        fields: [
          { slug: "title", name: "Title", type: "text", required: true, position: 0, options: {} },
          {
            slug: "summary",
            name: "Summary",
            type: "ai_summary",
            required: false,
            position: 1,
            options: { ai: { model: "haiku", prompt: "Sum", sourceFieldSlugs: ["title"] } },
          },
        ],
        views: [],
      },
      records: [],
    };
    await applyInstall(client, planFor([node]), { autoMerge: true });
    expect(JSON.stringify(calls)).not.toContain("sourceFieldSlugs");
  });

  it("toApiFieldOptions keeps the native alias and drops only the package-only keys", () => {
    expect(
      toApiFieldOptions({
        multiple: true,
        targetBaseSlug: "vendors",
        inverseFieldSlug: "products",
        choices: [{ id: "live", name: "Live" }],
        ai: { model: "haiku", sourceFieldSlugs: ["title"] },
      }),
    ).toEqual({
      multiple: true,
      targetBaseSlug: "vendors",
      choices: [{ id: "live", name: "Live" }],
      ai: { model: "haiku" },
    });
  });
});

describe("the five passes", () => {
  it("defers relation fields out of bases.create and into a later createField", async () => {
    const { calls, client } = createFakeServer();
    await applyInstall(
      client,
      planFor([relationBase("a", "b", "link"), relationBase("b", "a", "link")]),
      { autoMerge: true },
    );

    // Pass 1: bases.create carries the plain field only.
    const creates = calls.filter((call) => call.method === "bases.create");
    expect(creates).toHaveLength(2);
    for (const call of creates) {
      const fields = (call.input as { fields: { slug: string }[] }).fields;
      expect(fields.map((field) => field.slug)).toEqual(["title"]);
    }

    // Pass 2: both relation fields are added after BOTH bases exist — which is what a
    // cyclic A↔B pair needs and no base ordering could provide.
    const createFields = calls.filter((call) => call.method === "bases.createField");
    expect(createFields).toHaveLength(2);
    const firstCreateField = calls.findIndex((call) => call.method === "bases.createField");
    const lastBaseCreate = calls.map((call) => call.method).lastIndexOf("bases.create");
    expect(firstCreateField).toBeGreaterThan(lastBaseCreate);
  });

  it("patches inverseFieldId to a real field id in pass 3", async () => {
    const { calls, client } = createFakeServer();
    await applyInstall(
      client,
      planFor([relationBase("a", "b", "link"), relationBase("b", "a", "link")]),
      { autoMerge: true },
    );
    const patches = calls.filter((call) => call.method === "bases.fieldChangeRequest:update");
    expect(patches).toHaveLength(2);
    for (const patch of patches) {
      const options = (patch.input as { patch: { options: Record<string, unknown> } }).patch
        .options;
      expect(options.inverseFieldId).toMatch(/^bsf_/);
      expect(options).not.toHaveProperty("inverseFieldSlug");
    }
  });

  it("wires a reverse column to the forward field's real id in pass 3", async () => {
    const { calls, client } = createFakeServer();
    const opportunities = relationBase("opportunities", "companies", "deals");
    const companies = relationBase("companies", "opportunities", "link");
    const reverse = companies.base.fields.find((field) => field.slug === "link");
    if (!reverse) throw new Error("fixture lost its relation field");
    reverse.slug = "deals";
    reverse.options = {
      multiple: true,
      targetBaseSlug: "opportunities",
      reverseOfFieldSlug: "link",
    };
    await applyInstall(client, planFor([opportunities, companies]), { autoMerge: true });

    // Pass 2 creates the reverse column as a plain (empty) relation — the
    // package-only slug never reaches the server.
    const created = calls
      .filter((call) => call.method === "bases.createField")
      .map((call) => call.input as { slug: string; options: Record<string, unknown> });
    const createdReverse = created.find((input) => input.slug === "deals");
    expect(createdReverse?.options).not.toHaveProperty("reverseOfFieldSlug");
    expect(createdReverse?.options).not.toHaveProperty("reverseOfFieldId");

    // Pass 3 turns it into the reverse of opportunities.link by real id.
    const patch = calls
      .filter((call) => call.method === "bases.fieldChangeRequest:update")
      .map((call) => (call.input as { patch: { options: Record<string, unknown> } }).patch.options)
      .find((options) => "reverseOfFieldId" in options);
    expect(patch?.reverseOfFieldId).toMatch(/^bsf_/);
    expect(patch).not.toHaveProperty("reverseOfFieldSlug");
  });

  it("omits relation values from pass 4 and sets them in pass 5", async () => {
    const { calls, client } = createFakeServer();
    const a = relationBase("a", "b", "link");
    a.records = [{ key: "k1", fields: { title: "One", link: ["k2"] } }];
    const b = relationBase("b", "a", "link");
    b.records = [{ key: "k2", fields: { title: "Two" } }];
    await applyInstall(client, planFor([a, b]), { autoMerge: true });

    // Pass 4: relation values would be SILENTLY DROPPED server-side (their targets do
    // not exist yet), so they must not be sent here.
    const bulk = calls.filter((call) => call.method === "bases.createBulkChangeRequest");
    const proposed = bulk.flatMap(
      (call) => (call.input as { records: Record<string, unknown>[] }).records,
    );
    for (const proposedRecord of proposed) expect(proposedRecord).not.toHaveProperty("link");

    // Pass 5: the link is set to the newly minted id, not the package key.
    const updates = calls.filter((call) => call.method === "records.changeRequest:update");
    expect(updates).toHaveLength(1);
    const fields = (updates[0].input as { fields: Record<string, unknown> }).fields;
    expect(fields.link).toEqual(["rec_new_2"]);
    expect(fields.link).not.toContain("k2");
  });

  it("creates required-relation targets first and sends their canonical ids in pass 4", async () => {
    const { calls, client } = createFakeServer();
    const contacts = requiredRelationBase("contacts", "companies");
    contacts.records = [{ key: "contact-1", fields: { title: "Maya", link: "company-1" } }];
    const companies = plainBase("companies");
    companies.records = [{ key: "company-1", fields: { title: "Northstar" } }];

    // Deliberately put the dependent Base first: package order must not decide
    // whether required relations can be installed.
    await applyInstall(client, planFor([contacts, companies]), { autoMerge: true });

    const bulk = calls.filter((call) => call.method === "bases.createBulkChangeRequest");
    expect(bulk).toHaveLength(2);
    expect((bulk[0].input as { records: Record<string, unknown>[] }).records[0]).toEqual({
      title: "Northstar",
    });
    expect((bulk[1].input as { records: Record<string, unknown>[] }).records[0]).toEqual({
      title: "Maya",
      link: ["rec_new_1"],
    });
  });

  it("does not re-send a required relation in pass 5", async () => {
    const { calls, client } = createFakeServer();
    const contacts = requiredRelationBase("contacts", "companies");
    contacts.records = [{ key: "contact-1", fields: { title: "Maya", link: "company-1" } }];
    const companies = plainBase("companies");
    companies.records = [{ key: "company-1", fields: { title: "Northstar" } }];

    await applyInstall(client, planFor([contacts, companies]), { autoMerge: true });

    // Pass 4 already wrote the canonical id, so pass 5 has nothing to add — and a
    // no-op revise per row would be a change request, a review, a merge and a
    // commit in the history a reviewer reads.
    expect(calls.filter((call) => call.method === "records.changeRequest:update")).toHaveLength(0);
  });

  it("still runs pass 5 for an optional relation beside a required one", async () => {
    const { calls, client } = createFakeServer();
    const contacts = requiredRelationBase("contacts", "companies");
    contacts.base.fields.push({
      slug: "referrer",
      name: "Referrer",
      type: "relation",
      required: false,
      position: 2,
      options: { multiple: false, targetBaseSlug: "companies" },
    });
    contacts.records = [
      { key: "contact-1", fields: { title: "Maya", link: "company-1", referrer: "company-1" } },
    ];
    const companies = plainBase("companies");
    companies.records = [{ key: "company-1", fields: { title: "Northstar" } }];

    await applyInstall(client, planFor([contacts, companies]), { autoMerge: true });

    const updates = calls.filter((call) => call.method === "records.changeRequest:update");
    expect(updates).toHaveLength(1);
    // A record update REPLACES the field map, so the required link has to be
    // resent alongside the optional one it came here for.
    expect((updates[0].input as { fields: Record<string, unknown> }).fields).toEqual({
      title: "Maya",
      link: ["rec_new_1"],
      referrer: ["rec_new_1"],
    });
  });

  it("scopes relation keys to their target Base", async () => {
    const { calls, client } = createFakeServer();
    const contacts = requiredRelationBase("contacts", "companies");
    contacts.records = [{ key: "shared", fields: { title: "Maya", link: "shared" } }];
    const companies = plainBase("companies");
    companies.records = [{ key: "shared", fields: { title: "Northstar" } }];

    await applyInstall(client, planFor([contacts, companies]), { autoMerge: true });

    const bulk = calls.filter((call) => call.method === "bases.createBulkChangeRequest");
    expect((bulk[1].input as { records: Record<string, unknown>[] }).records[0]).toMatchObject({
      link: ["rec_new_1"],
    });
  });

  it("rejects a missing required relation target during planning", () => {
    const contacts = requiredRelationBase("contacts", "companies");
    contacts.records = [{ key: "contact-1", fields: { title: "Maya", link: "missing" } }];

    expect(() => planFor([contacts, plainBase("companies")])).toThrow(
      'requires "companies/missing"',
    );
  });

  it("rejects required relation cycles during planning", () => {
    const companies = requiredRelationBase("companies", "contacts");
    companies.records = [{ key: "company-1", fields: { title: "Northstar", link: "contact-1" } }];
    const contacts = requiredRelationBase("contacts", "companies");
    contacts.records = [{ key: "contact-1", fields: { title: "Maya", link: "company-1" } }];

    expect(() => planFor([companies, contacts])).toThrow(
      "Required sample relations contain a cycle",
    );
  });

  it("resends non-relation values in pass 5, because a revise REPLACES the field map", async () => {
    const { calls, client } = createFakeServer();
    const a = relationBase("a", "b", "link");
    a.records = [{ key: "k1", fields: { title: "One", link: ["k2"] } }];
    const b = relationBase("b", "a", "link");
    b.records = [{ key: "k2", fields: { title: "Two" } }];
    await applyInstall(client, planFor([a, b]), { autoMerge: true });

    const update = calls.find((call) => call.method === "records.changeRequest:update");
    const fields = (update?.input as { fields: Record<string, unknown> }).fields;
    // Sending only { link } would blank `title` — the revise commit stores exactly the
    // fields it is given.
    expect(fields.title).toBe("One");
  });

  it("batches records and merges every change request through review", async () => {
    const { calls, client } = createFakeServer();
    const node = relationBase("a", "b", "link");
    node.records = Array.from({ length: RECORD_BATCH_SIZE + 5 }, (_, index) => ({
      key: `k${String(index).padStart(4, "0")}`,
      fields: { title: `Row ${index}` },
    }));
    await applyInstall(client, planFor([node, relationBase("b", "a", "link")]), {
      autoMerge: true,
    });

    const bulk = calls.filter((call) => call.method === "bases.createBulkChangeRequest");
    expect(bulk).toHaveLength(2);
    expect((bulk[0].input as { records: unknown[] }).records).toHaveLength(RECORD_BATCH_SIZE);
    expect((bulk[1].input as { records: unknown[] }).records).toHaveLength(5);

    // Merging requires an approved status, so every merge is preceded by a review.
    const reviews = calls.filter((call) => call.method === "changeRequests.review").length;
    const merges = calls.filter((call) => call.method === "changeRequests.merge").length;
    expect(reviews).toBe(merges);
  });

  it("splits large Unicode reports by serialized request bytes and reuses the same membership keys", async () => {
    const node = plainBase("reports");
    node.records = ["report-a", "report-b", "report-c"].map((key) => ({
      key,
      fields: { title: "文".repeat(1024 * 1024) },
    }));
    const plan = planFor([node]);
    const first = createFakeServer();
    const second = createFakeServer();
    const result = await applyInstall(first.client, plan, { autoMerge: true });
    await applyInstall(second.client, plan, { autoMerge: true });
    const requests = first.calls.filter((call) => call.method === "bases.createBulkChangeRequest");
    const repeated = second.calls.filter((call) => call.method === "bases.createBulkChangeRequest");
    expect(
      requests.map((request) => (request.input as { records: unknown[] }).records.length),
    ).toEqual([2, 1]);
    for (const request of requests) {
      expect(Buffer.byteLength(JSON.stringify(request.input), "utf8")).toBeLessThan(
        8 * 1024 * 1024,
      );
    }
    const keys = requests.map(
      (request) => (request.input as { idempotencyKey: string }).idempotencyKey,
    );
    expect(keys).toEqual(
      repeated.map((request) => (request.input as { idempotencyKey: string }).idempotencyKey),
    );
    expect(new Set(keys).size).toBe(2);
    expect(keys.every((key) => key.startsWith("pkg:my-package:bytes-v1:"))).toBe(true);
    expect(keys).not.toContain(batchIdempotencyKey("my-package", "report-a"));
    expect(result.created.records).toBe(3);
  });

  it("rejects a record that cannot fit one request before creating folders or uploading bytes", async () => {
    const { client, calls } = createFakeServer();
    const node = plainBase("reports");
    node.records = [{ key: "huge-report", fields: { title: "x".repeat(64 * 1024 * 1024) } }];
    await expect(applyInstall(client, planFor([node]), { autoMerge: true })).rejects.toThrow(
      /huge-report.*reports.*install limit/,
    );
    expect(calls).toEqual([]);
  });

  it("rejects incomplete batch receipts before reporting records as installed", async () => {
    const { client, calls } = createFakeServer();
    const node = plainBase("reports");
    node.records = ["first", "second"].map((key) => ({ key, fields: { title: key } }));
    const broken = {
      ...client,
      changeRequests: {
        ...client.changeRequests,
        merge: async () => ({ results: [{ ok: true, changeRequest: { operations: [] } }] }),
      },
    } as unknown as PackageClient;
    await expect(applyInstall(broken, planFor([node]), { autoMerge: true })).rejects.toThrow(
      /0 created operations for 2 records/,
    );
    expect(calls.filter((call) => call.method === "records.changeRequest:update")).toEqual([]);
  });

  it("restores the source field order after a relation was appended behind plain fields", async () => {
    const { client, calls } = createFakeServer();
    const node = relationBase("contacts", "contacts", "link");
    node.base.fields.push({
      slug: "notes",
      name: "Notes",
      type: "text",
      required: false,
      position: 2,
      options: {},
    });
    await applyInstall(client, planFor([node]), { autoMerge: true });
    const order = calls.find((call) => call.method === "bases.fieldChangeRequest:reorder");
    expect(order?.input).toMatchObject({
      baseId: "bse_1",
      fieldIds: ["bsf_1", "bsf_3", "bsf_2"],
      autoMerge: true,
    });
    expect(calls.findIndex((call) => call.method === "bases.createField")).toBeLessThan(
      calls.indexOf(order as Call),
    );
  });

  it("sets a deterministic idempotency key per batch (§7.5)", async () => {
    const { calls, client } = createFakeServer();
    const node = relationBase("a", "b", "link");
    node.records = [{ key: "k1", fields: { title: "One" } }];
    await applyInstall(client, planFor([node, relationBase("b", "a", "link")]), {
      autoMerge: true,
    });

    const bulk = calls.find((call) => call.method === "bases.createBulkChangeRequest");
    expect((bulk?.input as { idempotencyKey: string }).idempotencyKey).toBe("pkg:my-package:k1");
  });

  it("skips computed field values, keeping only the definitions", async () => {
    const { calls, client } = createFakeServer();
    const node: PackageBaseNode = {
      type: "base",
      slug: "posts",
      name: "posts",
      description: "",
      position: 0,
      base: {
        name: "posts",
        description: "",
        position: 0,
        fields: [
          { slug: "title", name: "Title", type: "text", required: true, position: 0, options: {} },
          {
            slug: "made",
            name: "Made",
            type: "created_time",
            required: false,
            position: 1,
            options: {},
          },
        ],
        views: [],
      },
      records: [{ key: "k1", fields: { title: "One", made: "2026-01-01T00:00:00Z" } }],
    };
    await applyInstall(client, planFor([node]), { autoMerge: true });
    const bulk = calls.find((call) => call.method === "bases.createBulkChangeRequest");
    const proposed = (bulk?.input as { records: Record<string, unknown>[] }).records[0];
    expect(proposed).toEqual({ title: "One" });
  });

  it("proposes docs as change requests without --auto-merge", async () => {
    const { calls, client } = createFakeServer();
    const plan = planFor([
      { type: "doc", slug: "faq", name: "FAQ", description: "", position: 0, body: "hi" },
    ]);
    const result = await applyInstall(client, plan, { autoMerge: false });
    expect(calls.some((call) => call.method === "docs.create")).toBe(true);
    expect(result.created.folders).toBe(1);
  });

  /**
   * Regression: a plain Base's records used to be dropped on the floor by a
   * review-first install. `bases.create` without autoMerge returns a PENDING change
   * request and therefore no base id, apply bailed out at "not materialized", and the
   * records — the whole point of the package — silently never got proposed. The user
   * merged the change request and got an empty Base, with no error and no warning.
   */
  it("proposes a plain Base's records for review without --auto-merge (never drops them)", async () => {
    const { calls, client } = createFakeServer();
    const plan = planFor([
      {
        type: "base",
        slug: "blog",
        name: "Blog",
        description: "",
        position: 0,
        base: {
          name: "Blog",
          description: "",
          fields: [
            {
              slug: "title",
              name: "Title",
              type: "text",
              required: true,
              position: 0,
              options: {},
            },
          ],
          views: [],
        },
        records: [{ key: "k1", fields: { title: "One" } }],
      },
    ]);
    const result = await applyInstall(client, plan, { autoMerge: false });

    // The Base is structure: created immediately, so it HAS an id to hang records on.
    const create = calls.find((call) => call.method === "bases.create");
    expect((create?.input as { autoMerge?: boolean }).autoMerge).toBe(true);

    // The records are content: proposed, and left pending for a human.
    const bulk = calls.find((call) => call.method === "bases.createBulkChangeRequest");
    expect(bulk).toBeDefined();
    expect((bulk?.input as { records: unknown[] }).records).toHaveLength(1);
    expect(calls.some((call) => call.method === "changeRequests.merge")).toBe(false);
    expect(result.pendingChangeRequests).toBeGreaterThan(0);
    expect(result.created.records).toBe(0);
  });

  it("merges a plain Base's records on the spot with --auto-merge", async () => {
    const { calls, client } = createFakeServer();
    const plan = planFor([
      {
        type: "base",
        slug: "blog",
        name: "Blog",
        description: "",
        position: 0,
        base: {
          name: "Blog",
          description: "",
          fields: [
            {
              slug: "title",
              name: "Title",
              type: "text",
              required: true,
              position: 0,
              options: {},
            },
          ],
          views: [],
        },
        records: [{ key: "k1", fields: { title: "One" } }],
      },
    ]);
    const result = await applyInstall(client, plan, { autoMerge: true });
    expect(calls.some((call) => call.method === "changeRequests.merge")).toBe(true);
    expect(result.created.records).toBe(1);
  });
});

describe("doc images the package carries", () => {
  /** The PUT of the bytes to the presigned url — the one step that is not an oRPC call. */
  const stubUploadFetch = () => {
    const put = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", put);
    return put;
  };

  const docNode = (body: string): PackageTree["nodes"][number] => ({
    type: "doc",
    slug: "spec",
    name: "Spec",
    description: "",
    position: 0,
    body,
  });

  const pngAsset = (assetId: string) => ({
    assetId,
    fileName: "diagram.png",
    mimeType: "image/png",
    contentHash: "sha256:abc",
    bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
  });

  beforeEach(() => stubUploadFetch());
  afterEach(() => vi.unstubAllGlobals());

  it("keeps a large file tree to eight complete uploads at a time", async () => {
    const { client, calls } = createFakeServer();
    let active = 0;
    let peak = 0;
    const order: string[] = [];
    const limited = {
      ...client,
      assets: {
        ...client.assets,
        createUploadUrl: async (input: { fileName: string }) => {
          active++;
          peak = Math.max(peak, active);
          return client.assets.createUploadUrl(
            input as Parameters<typeof client.assets.createUploadUrl>[0],
          );
        },
        confirm: async (input: Parameters<typeof client.assets.confirm>[0]) => {
          await new Promise<void>((resolve) => setImmediate(resolve));
          order.push(input.fileName);
          active--;
          return client.assets.confirm(input);
        },
      },
    } as unknown as PackageClient;
    const files = Array.from({ length: 25 }, (_, index) => ({
      path: `image-${index}.png`,
      bytes: Buffer.from([index]),
    }));
    const result = await applyInstall(
      limited,
      planFor([
        {
          type: "drive",
          slug: "images",
          name: "Images",
          description: "",
          position: 0,
          files,
        },
      ]),
      { autoMerge: true },
    );
    expect(peak).toBe(8);
    expect(active).toBe(0);
    expect(order).toHaveLength(25);
    const created = calls.find((call) => call.method === "fileTrees.create");
    expect(result.created.files).toBe(25);
    expect(
      (created?.input as { files: { path: string }[] }).files.map((file) => file.path),
    ).toEqual(files.map((file) => file.path));
  });

  it("uploads the bytes and rewrites the body to the NEW asset id", async () => {
    const { calls, client } = createFakeServer();
    const plan = planFor([docNode("# Spec\n\n![](/api/assets/astold/raw)")], [pngAsset("astold")]);
    const result = await applyInstall(client, plan, { autoMerge: true });

    const created = calls.find((call) => call.method === "docs.create");
    const body = (created?.input as { body: string }).body;
    // The old id is host-local and does not exist here; the new one does.
    expect(body).toContain("/api/assets/ast_new_1/raw");
    expect(body).not.toContain("astold");
    expect(result.warnings).toEqual([]);
  });

  it("uploads before creating the doc — the map has to exist when the body is written", async () => {
    const { calls, client } = createFakeServer();
    await applyInstall(
      client,
      planFor([docNode("![](/api/assets/astold/raw)")], [pngAsset("astold")]),
      { autoMerge: true },
    );
    const methods = calls.map((call) => call.method);
    expect(methods.indexOf("assets.confirm")).toBeLessThan(methods.indexOf("docs.create"));
  });

  it("records the image under the same upload context the Doc editor uses", async () => {
    const { calls, client } = createFakeServer();
    await applyInstall(
      client,
      planFor([docNode("![](/api/assets/astold/raw)")], [pngAsset("astold")]),
      { autoMerge: true },
    );
    expect(
      (calls.find((c) => c.method === "assets.confirm")?.input as { context: string }).context,
    ).toBe("doc");
  });

  it("carries an image shared by two docs once, and rewrites both", async () => {
    const { calls, client } = createFakeServer();
    const plan = planFor(
      [
        docNode("![](/api/assets/astold/raw)"),
        { ...docNode("![](/api/assets/astold/raw)"), slug: "other", name: "Other", position: 1 },
      ],
      [pngAsset("astold")],
    );
    await applyInstall(client, plan, { autoMerge: true });

    expect(calls.filter((call) => call.method === "assets.confirm")).toHaveLength(1);
    for (const call of calls.filter((call) => call.method === "docs.create")) {
      expect((call.input as { body: string }).body).toContain("/api/assets/ast_new_1/raw");
    }
  });

  it("leaves a reference the package did not carry alone, and warns naming it", async () => {
    const { calls, client } = createFakeServer();
    const plan = planFor(
      [docNode("![carried](/api/assets/astold/raw) ![missing](/api/assets/astgone/raw)")],
      [pngAsset("astold")],
    );
    const result = await applyInstall(client, plan, { autoMerge: true });

    const body = (calls.find((call) => call.method === "docs.create")?.input as { body: string })
      .body;
    // A partial map must never corrupt what it does not know about.
    expect(body).toContain("/api/assets/ast_new_1/raw");
    expect(body).toContain("/api/assets/astgone/raw");
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("astgone");
    expect(result.warnings[0]).not.toContain("astold");
  });

  it("says nothing about a doc whose every image was carried", async () => {
    const { client } = createFakeServer();
    const result = await applyInstall(
      client,
      planFor([docNode("![](/api/assets/astold/raw)")], [pngAsset("astold")]),
      { autoMerge: true },
    );
    expect(result.warnings).toEqual([]);
  });

  it("still warns for a package from an older exporter that carries no assets at all", async () => {
    const { client } = createFakeServer();
    const result = await applyInstall(client, planFor([docNode("![](/api/assets/astold/raw)")]), {
      autoMerge: true,
    });
    expect(result.warnings[0]).toContain("astold");
  });

  it("skips the image (not the install) when the host cannot take a client upload", async () => {
    const { calls, client } = createFakeServer();
    // A local-disk host answers with a root-relative relay sentinel only its own
    // web UI understands — see uploadAsset.
    const original = client.assets.createUploadUrl;
    client.assets.createUploadUrl = (async (input: unknown) => {
      const result = (await original(input as never)) as { uploadUrl: string };
      return { ...result, uploadUrl: "/api/storage/upload" };
    }) as typeof client.assets.createUploadUrl;

    const result = await applyInstall(
      client,
      planFor([docNode("![](/api/assets/astold/raw)")], [pngAsset("astold")]),
      { autoMerge: true },
    );

    // The doc still installs, with its original reference and two warnings: the
    // skipped upload, and the image the doc is therefore missing.
    expect(calls.some((call) => call.method === "docs.create")).toBe(true);
    expect(result.warnings.join("\n")).toContain("diagram.png");
    expect(result.warnings.join("\n")).toContain("astold");
  });
});

describe("batchIdempotencyKey", () => {
  it("is stable for the same package and batch", () => {
    expect(batchIdempotencyKey("support-kb", "rec_01J")).toBe("pkg:support-kb:rec_01J");
  });
});
