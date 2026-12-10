import { describe, expect, it, vi } from "vitest";
import {
  type AirAppProvisioningClient,
  type AirAppResourceConfig,
  AirAppSetupError,
  buildAirAppFileOperations,
  buildProvisionOperations,
  inspectProvisionedResources,
  provisionDeclaredResources,
  publishAirApp,
  resolveAirAppFileAssets,
  resolveProvisionedFolder,
} from "./airapp.js";

const FIELDS = [
  { slug: "contact-id", name: "Contact ID", type: "text" as const, required: true, options: {} },
  { slug: "name", name: "Name", type: "text" as const, required: false, options: {} },
];

const config = (overrides: Partial<AirAppResourceConfig> = {}): AirAppResourceConfig => ({
  appId: "kelly-crm",
  appName: "Kelly CRM",
  schemaVersion: 1,
  folder: { slug: "kelly-crm", name: "Kelly CRM", description: "CRM workspace" },
  bases: [
    {
      key: "contacts",
      slug: "kelly-crm-contacts-v1",
      name: "Contacts",
      description: "People",
      fields: FIELDS,
    },
  ],
  ...overrides,
});

const node = (overrides: Record<string, unknown> = {}) => ({
  id: "node-1",
  type: "folder",
  slug: "kelly-crm",
  name: "Kelly CRM",
  description: "CRM workspace",
  baseId: null,
  metadata: {},
  ...overrides,
});

const baseChild = (overrides: Record<string, unknown> = {}) =>
  node({
    id: "node-base",
    type: "base",
    slug: "kelly-crm-contacts-v1",
    name: "Contacts",
    description: "People",
    baseId: "base-1",
    ...overrides,
  });

const owned = (resourceKey: string, schemaVersion = 1) => ({
  appId: "kelly-crm",
  resourceKey,
  schemaVersion,
});

// Test doubles carry only the fields provisioning actually reads, so they are
// deliberately looser than the real NodeVO/folder detail shapes.
type TestNode = ReturnType<typeof node>;
const asFolder = (folderNode: TestNode, children: TestNode[]) =>
  ({ node: folderNode, children }) as unknown as Parameters<typeof resolveProvisionedFolder>[0];

describe("resolveProvisionedFolder — ownership rules", () => {
  it("reports everything missing when the Folder does not exist", () => {
    const result = resolveProvisionedFolder(null, config());
    expect(result.folder).toBeNull();
    expect(result.missing).toHaveLength(1);
    expect(result.bases).toHaveLength(0);
  });

  it("resolves a fully-stamped Folder with no repairs", () => {
    const result = resolveProvisionedFolder(
      asFolder(node({ metadata: owned("app-root") }), [baseChild({ metadata: owned("contacts") })]),
      config(),
    );
    expect(result.folder?.nodeId).toBe("node-1");
    expect(result.bases[0]).toMatchObject({ nodeId: "node-base", baseId: "base-1" });
    expect(result.missing).toHaveLength(0);
    expect(result.repairs).toHaveLength(0);
  });

  it("queues a repair — not a recreate — when the stamp is a stale schemaVersion", () => {
    const result = resolveProvisionedFolder(
      asFolder(node({ metadata: owned("app-root", 0) }), [
        baseChild({ metadata: owned("contacts", 0) }),
      ]),
      config(),
    );
    expect(result.repairs.map((repair) => repair.resourceKey)).toEqual(["app-root", "contacts"]);
    // The data still resolves — a version bump must never orphan live Bases.
    expect(result.bases[0]?.baseId).toBe("base-1");
    expect(result.missing).toHaveLength(0);
  });

  it("refuses a Folder stamped by a different app", () => {
    expect(() =>
      resolveProvisionedFolder(
        asFolder(node({ metadata: { appId: "someone-else", resourceKey: "app-root" } }), []),
        config(),
      ),
    ).toThrow(/SETUP_CONFLICT/);
  });

  it("refuses a node that is not a Folder, or whose slug differs", () => {
    expect(() => resolveProvisionedFolder(asFolder(node({ type: "base" }), []), config())).toThrow(
      /SETUP_CONFLICT/,
    );
    expect(() =>
      resolveProvisionedFolder(asFolder(node({ slug: "something-else" }), []), config()),
    ).toThrow(/SETUP_CONFLICT/);
  });

  it("claims an unstamped Folder only on an exact declaration match", () => {
    const claimed = resolveProvisionedFolder(asFolder(node(), [baseChild()]), config());
    expect(claimed.folder?.nodeId).toBe("node-1");
    expect(claimed.repairs).toHaveLength(2);
  });

  it.each([
    ["name", { name: "Quarterly planning" }],
    ["description", { description: "Someone else's notes" }],
  ])(
    "refuses an unstamped Folder whose %s diverges from the declaration",
    (_attribute, divergence) => {
      // Children are present on purpose: without them this would also trip the
      // "unstamped Folder is missing a declared resource" branch, and a loose
      // /SETUP_CONFLICT/ assertion would pass even if the ownership fingerprint
      // were removed entirely. Assert the ownership message specifically.
      expect(() =>
        resolveProvisionedFolder(asFolder(node(divergence), [baseChild()]), config()),
      ).toThrow(/SETUP_CONFLICT: The Folder kelly-crm does not belong to this app/);
    },
  );

  it("refuses an unstamped Base whose structure diverges from the declaration", () => {
    expect(() =>
      resolveProvisionedFolder(
        asFolder(node({ metadata: owned("app-root") }), [baseChild({ name: "Leads" })]),
        config(),
      ),
    ).toThrow(/SETUP_CONFLICT: The resource kelly-crm-contacts-v1 does not match/);
  });

  it("refuses to claim an unstamped Folder that is missing a declared Base", () => {
    expect(() => resolveProvisionedFolder(asFolder(node(), []), config())).toThrow(
      /SETUP_CONFLICT.*kelly-crm-contacts-v1/,
    );
  });

  it("refuses to claim an unstamped Folder holding an unattributable extra node", () => {
    expect(() =>
      resolveProvisionedFolder(
        asFolder(node(), [baseChild(), node({ id: "x", slug: "someone-elses-notes" })]),
        config(),
      ),
    ).toThrow(/SETUP_CONFLICT.*someone-elses-notes/);
  });

  it("refuses when two children share the declared slug", () => {
    expect(() =>
      resolveProvisionedFolder(
        asFolder(node({ metadata: owned("app-root") }), [
          baseChild({ id: "a", metadata: owned("contacts") }),
          baseChild({ id: "b", metadata: owned("contacts") }),
        ]),
        config(),
      ),
    ).toThrow(/SETUP_CONFLICT/);
  });

  it("refuses when the declared slug is taken by a non-Base node", () => {
    expect(() =>
      resolveProvisionedFolder(
        asFolder(node({ metadata: owned("app-root") }), [
          baseChild({ type: "doc", baseId: null, metadata: owned("contacts") }),
        ]),
        config(),
      ),
    ).toThrow(/SETUP_CONFLICT/);
  });

  it("carries a machine-readable code, not just a prefixed message", () => {
    try {
      resolveProvisionedFolder(asFolder(node({ slug: "other" }), []), config());
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(AirAppSetupError);
      expect((error as AirAppSetupError).code).toBe("SETUP_CONFLICT");
      // The historical `"CODE: detail"` message shape is preserved so apps that
      // parse the prefix keep working while they migrate to `.code`.
      expect((error as AirAppSetupError).message).toMatch(/^SETUP_CONFLICT: /);
    }
  });
});

describe("buildProvisionOperations", () => {
  it("nests new Bases under the new Folder via a temp ref in one change request", () => {
    const operations = buildProvisionOperations(config(), null, config().bases);
    expect(operations).toHaveLength(2);
    expect(operations[0]).toMatchObject({ kind: "create", nodeType: "folder", ref: "app-root" });
    expect(operations[1]).toMatchObject({ kind: "create", parentNodeRef: "app-root" });
    expect(operations[1]).not.toHaveProperty("parentNodeId");
  });

  it("parents new Bases by id when the Folder already exists", () => {
    const operations = buildProvisionOperations(config(), { nodeId: "node-1" }, config().bases);
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({ parentNodeId: "node-1", nodeType: "base" });
  });

  it("stamps ownership on everything it creates", () => {
    const operations = buildProvisionOperations(config(), null, config().bases);
    expect(operations[0]).toMatchObject({ metadata: owned("app-root") });
    expect(operations[1]).toMatchObject({ metadata: owned("contacts") });
  });
});

interface FakeClientOptions {
  roots?: unknown[];
  folder?: unknown;
  changeRequest?: unknown;
  createError?: unknown;
}

const fakeClient = (options: FakeClientOptions = {}) => {
  const calls = { list: 0, get: 0, create: 0, updateMetadata: 0 };
  const client = {
    nodes: {
      list: vi.fn(async () => {
        calls.list += 1;
        return options.roots ?? [];
      }),
      get: vi.fn(async () => {
        calls.get += 1;
        if (!options.folder) throw Object.assign(new Error("nope"), { code: "NOT_FOUND" });
        return options.folder;
      }),
      createChangeRequest: vi.fn(async () => {
        calls.create += 1;
        if (options.createError) throw options.createError;
        return options.changeRequest ?? { id: "cr-1", status: "merged" };
      }),
      updateMetadata: vi.fn(async () => {
        calls.updateMetadata += 1;
        return {};
      }),
    },
    bases: { get: vi.fn(async () => ({})) },
  };
  return { client: client as unknown as AirAppProvisioningClient, calls, spies: client };
};

describe("inspectProvisionedResources", () => {
  it("discovers the Folder by slug when no id is pinned", async () => {
    const folderNode = node({ metadata: owned("app-root") });
    const { client } = fakeClient({
      roots: [{ ...node({ id: "root", slug: "root" }), children: [folderNode] }],
      folder: { node: folderNode, children: [baseChild({ metadata: owned("contacts") })] },
    });
    const result = await inspectProvisionedResources(client, config());
    expect(result.folder?.nodeId).toBe("node-1");
    expect(result.bases).toHaveLength(1);
  });

  it("treats a missing Folder as 'not provisioned yet', not an error", async () => {
    const { client } = fakeClient({ roots: [] });
    const result = await inspectProvisionedResources(client, config());
    expect(result.folder).toBeNull();
    expect(result.missing).toHaveLength(1);
  });

  it("refuses when the slug matches more than one Folder", async () => {
    const dup = node({ metadata: owned("app-root") });
    const { client } = fakeClient({ roots: [dup, { ...dup, id: "node-2" }] });
    await expect(inspectProvisionedResources(client, config())).rejects.toThrow(/SETUP_CONFLICT/);
  });
});

describe("provisionDeclaredResources", () => {
  it("submits one change request and returns the materialized resources", async () => {
    const folderNode = node({ metadata: owned("app-root") });
    const state = fakeClient({ roots: [], changeRequest: { id: "cr-1", status: "merged" } });
    // First inspect finds nothing; after the merge the Folder reads back.
    let created = false;
    state.spies.nodes.list.mockImplementation(async () =>
      created ? [{ ...folderNode, children: [] }] : [],
    );
    state.spies.nodes.get.mockImplementation(async () => ({
      node: folderNode,
      children: [baseChild({ metadata: owned("contacts") })],
    }));
    state.spies.nodes.createChangeRequest.mockImplementation(async () => {
      created = true;
      return { id: "cr-1", status: "merged" };
    });

    const result = await provisionDeclaredResources(state.client, config());
    expect(state.spies.nodes.createChangeRequest).toHaveBeenCalledTimes(1);
    expect(result.folder?.nodeId).toBe("node-1");
    expect(result.missing).toHaveLength(0);
  });

  it("reports a pending change request as SETUP_PENDING, not a failure", async () => {
    const state = fakeClient({ roots: [], changeRequest: { id: "cr-9", status: "pending" } });
    await expect(provisionDeclaredResources(state.client, config())).rejects.toThrow(
      /SETUP_PENDING.*cr-9/,
    );
  });

  it("maps a FORBIDDEN create onto SETUP_PERMISSION", async () => {
    const state = fakeClient({ roots: [], createError: { code: "FORBIDDEN" } });
    await expect(provisionDeclaredResources(state.client, config())).rejects.toThrow(
      /SETUP_PERMISSION/,
    );
  });

  it("shares one in-flight submission across concurrent callers", async () => {
    const state = fakeClient({ roots: [], changeRequest: { id: "cr-1", status: "pending" } });
    const results = await Promise.allSettled([
      provisionDeclaredResources(state.client, config()),
      provisionDeclaredResources(state.client, config()),
      provisionDeclaredResources(state.client, config()),
    ]);
    expect(results.every((result) => result.status === "rejected")).toBe(true);
    // Without the shared promise this would submit the structure three times.
    expect(state.spies.nodes.createChangeRequest).toHaveBeenCalledTimes(1);
  });

  it("keeps in-flight state per client, so two clients do not block each other", async () => {
    // The copied module kept this in a module-level global: a page holding two
    // clients (or one app talking to two servers) shared a single in-flight
    // promise, and the second client silently received the first one's result.
    const a = fakeClient({ roots: [], changeRequest: { id: "cr-a", status: "pending" } });
    const b = fakeClient({ roots: [], changeRequest: { id: "cr-b", status: "pending" } });
    const [resultA, resultB] = await Promise.allSettled([
      provisionDeclaredResources(a.client, config()),
      provisionDeclaredResources(b.client, config()),
    ]);
    expect(resultA.status === "rejected" && String(resultA.reason)).toMatch(/cr-a/);
    expect(resultB.status === "rejected" && String(resultB.reason)).toMatch(/cr-b/);
    expect(a.spies.nodes.createChangeRequest).toHaveBeenCalledTimes(1);
    expect(b.spies.nodes.createChangeRequest).toHaveBeenCalledTimes(1);
  });

  it("does not resubmit when a concurrent process already created everything", async () => {
    const folderNode = node({ metadata: owned("app-root") });
    const state = fakeClient({ roots: [] });
    let inspectCount = 0;
    state.spies.nodes.list.mockImplementation(async () => {
      inspectCount += 1;
      return inspectCount === 1 ? [] : [{ ...folderNode, children: [] }];
    });
    state.spies.nodes.get.mockImplementation(async () => ({
      node: folderNode,
      children: [baseChild({ metadata: owned("contacts") })],
    }));
    state.spies.nodes.createChangeRequest.mockImplementation(async () => {
      throw new Error("slug already taken");
    });

    const result = await provisionDeclaredResources(state.client, config());
    expect(result.folder?.nodeId).toBe("node-1");
  });
});

// The four App-in-Skills on the richer provisioning variant declare an AirApp
// node alongside their Bases, and evolve those Bases by appending fields. Both
// behaviours are ported from `kelly-jobhunt`'s own provisioning test suite,
// which is the de-facto spec for them.
const airAppConfig = (overrides: Partial<AirAppResourceConfig> = {}) =>
  config({
    airApp: { slug: "kelly-crm-app", name: "Kelly CRM", resourceKey: "airapp" },
    ...overrides,
  });

const airAppChild = (overrides: Record<string, unknown> = {}) =>
  node({
    id: "node-airapp",
    type: "airapp",
    slug: "kelly-crm-app",
    name: "Kelly CRM",
    description: "",
    ...overrides,
  });

describe("declared AirApp node", () => {
  it("stamps an unstamped AirApp inside an otherwise-legacy Folder", () => {
    const result = resolveProvisionedFolder(
      asFolder(node(), [baseChild(), airAppChild()]),
      airAppConfig(),
    );
    expect(result.repairs.map((repair) => repair.resourceKey)).toContain("airapp");
    expect(result.folder?.nodeId).toBe("node-1");
    expect(result.airApp).toEqual({ nodeId: "node-airapp" });
  });

  it("leaves an already-stamped AirApp alone", () => {
    const result = resolveProvisionedFolder(
      asFolder(node({ metadata: owned("app-root") }), [
        baseChild({ metadata: owned("contacts") }),
        airAppChild({ metadata: owned("airapp") }),
      ]),
      airAppConfig(),
    );
    expect(result.repairs).toHaveLength(0);
    expect(result.airApp).toEqual({ nodeId: "node-airapp" });
  });

  it("still refuses a legacy Folder holding somebody else's AirApp", () => {
    // The AirApp exemption is scoped to the one we declare; without that, any
    // stray AirApp would launder an unclaimable Folder into a claimable one.
    expect(() =>
      resolveProvisionedFolder(
        asFolder(node(), [baseChild(), airAppChild({ slug: "someone-elses-app", name: "Other" })]),
        airAppConfig(),
      ),
    ).toThrow(/SETUP_CONFLICT.*someone-elses-app/);
  });

  it("treats an AirApp as an unattributable stranger when none is declared", () => {
    expect(() =>
      resolveProvisionedFolder(asFolder(node(), [baseChild(), airAppChild()]), config()),
    ).toThrow(/SETUP_CONFLICT.*kelly-crm-app/);
  });

  it("reports no AirApp when the Folder holds one but this app declares none", () => {
    const result = resolveProvisionedFolder(
      asFolder(node({ metadata: owned("app-root") }), []),
      config(),
    );
    expect(result.airApp).toBeNull();
  });

  it("reports no AirApp when declared but not found under the Folder", () => {
    const result = resolveProvisionedFolder(
      asFolder(node({ metadata: owned("app-root") }), [baseChild({ metadata: owned("contacts") })]),
      airAppConfig(),
    );
    expect(result.airApp).toBeNull();
  });

  it("reports null airApp (not `missing`) when the Folder itself does not exist yet", () => {
    const result = resolveProvisionedFolder(null, airAppConfig());
    expect(result.airApp).toBeNull();
  });

  it("recognizes a just-published AirApp even though fileTrees.create stamps its own metadata.version", () => {
    // Regression: confirmed against a live busabase server — `fileTrees.create`
    // always writes `{ version: "0.1.0" }` into a fresh Skill/Drive/AirApp
    // node's metadata, even before any app ownership stamp. The old
    // `hasEmptyMetadata` legacy-claim test required *literally* empty
    // metadata, so a node `publishAirApp` had just created was invisible to
    // the very next `inspectProvisionedResources` call — `airApp` came back
    // `null` and a second publish would have proposed a duplicate AirApp
    // instead of an update to the one that already existed.
    const result = resolveProvisionedFolder(
      asFolder(node({ metadata: owned("app-root") }), [
        baseChild({ metadata: owned("contacts") }),
        airAppChild({ metadata: { version: "0.1.0" } }),
      ]),
      airAppConfig(),
    );
    expect(result.airApp).toEqual({ nodeId: "node-airapp" });
    expect(result.repairs.map((repair) => repair.resourceKey)).toContain("airapp");
  });
});

describe("buildAirAppFileOperations", () => {
  it("creates a path the deployed node does not have yet", () => {
    const ops = buildAirAppFileOperations([{ path: "app/new.js", content: "x" }], []);
    expect(ops).toEqual([{ kind: "create", path: "app/new.js", content: "x" }]);
  });

  it("updates a path the deployed node already has", () => {
    const ops = buildAirAppFileOperations(
      [{ path: "server.js", content: "updated" }],
      ["server.js", "package.json"],
    );
    expect(ops).toEqual([{ kind: "update", path: "server.js", content: "updated" }]);
  });

  it("never proposes deleting a remote-only path — package.json is simply absent from the ops", () => {
    const ops = buildAirAppFileOperations(
      [{ path: "server.js", content: "x" }],
      ["server.js", "package.json"],
    );
    expect(ops.some((op) => op.path === "package.json")).toBe(false);
  });

  it("carries mimeType through only when the local file declares one", () => {
    const ops = buildAirAppFileOperations(
      [
        { path: "app/icon.svg", content: "<svg/>", mimeType: "image/svg+xml" },
        { path: "app/index.html", content: "<html/>" },
      ],
      [],
    );
    expect(ops[0]).toMatchObject({ mimeType: "image/svg+xml" });
    expect(ops[1]).not.toHaveProperty("mimeType");
  });
});

describe("publishAirApp", () => {
  const files = [{ path: "server.js", content: "console.log(1)" }];

  it("throws SETUP_CONFLICT when the app declares no airApp", async () => {
    const client = { nodes: {}, bases: {}, fileTrees: {} } as unknown as Parameters<
      typeof publishAirApp
    >[0];
    await expect(publishAirApp(client, config(), files)).rejects.toThrow(
      /SETUP_CONFLICT.*does not declare an airApp/,
    );
  });

  it("throws SETUP_REQUIRED when the Folder does not exist yet", async () => {
    const client = {
      nodes: {
        get: vi.fn().mockRejectedValue({ status: 404 }),
        list: vi.fn().mockResolvedValue([]),
      },
      bases: {},
      fileTrees: {},
    } as unknown as Parameters<typeof publishAirApp>[0];
    await expect(publishAirApp(client, airAppConfig(), files)).rejects.toThrow(/SETUP_REQUIRED/);
  });

  it("creates the AirApp as a pending CR when the credential cannot write", async () => {
    const folderNode = node({ metadata: owned("app-root") });
    const create = vi
      .fn()
      .mockResolvedValue({ id: "cr-create", status: "in_review", materialized: false });
    const list = vi.fn().mockResolvedValue({ changeRequests: [], nextCursor: null });
    const client = {
      nodes: {
        get: vi
          .fn()
          .mockResolvedValue(asFolder(folderNode, [baseChild({ metadata: owned("contacts") })])),
      },
      bases: {},
      fileTrees: { create },
      changeRequests: { list },
    } as unknown as Parameters<typeof publishAirApp>[0];

    const result = await publishAirApp(
      client,
      airAppConfig({ folder: { ...config().folder, nodeId: "node-1" } }),
      files,
    );

    expect(result).toEqual({ status: "created", merged: false, changeRequestId: "cr-create" });
    expect(list).toHaveBeenCalledWith({ status: ["in_review"] });
    // Not `autoMerge: false` and not `true` — ABSENT, which is what makes the
    // publish follow the server's permission-aware default.
    expect(create.mock.calls[0][0]).not.toHaveProperty("autoMerge");
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "airapp",
        parentNodeId: "node-1",
        slug: "kelly-crm-app",
        mergeMode: "replace",
        files,
      }),
    );
  });

  it("reuses a still-pending create CR instead of proposing a duplicate", async () => {
    // Regression: calling publishAirApp a second time before the first create
    // CR is reviewed used to always propose another identical create for the
    // same slug — inspectProvisionedResources only ever sees materialized
    // nodes, so it had no way to know one was already pending.
    const folderNode = node({ metadata: owned("app-root") });
    const create = vi.fn();
    const list = vi.fn().mockResolvedValue({
      changeRequests: [
        {
          id: "cr-already-pending",
          operations: [
            {
              headCommit: {
                payload: { kind: "create", nodeType: "airapp", slug: "kelly-crm-app" },
              },
            },
          ],
        },
        {
          id: "cr-unrelated",
          operations: [
            {
              headCommit: {
                payload: { kind: "create", nodeType: "base", slug: "kelly-crm-contacts-v2" },
              },
            },
          ],
        },
      ],
      nextCursor: null,
    });
    const client = {
      nodes: {
        get: vi
          .fn()
          .mockResolvedValue(asFolder(folderNode, [baseChild({ metadata: owned("contacts") })])),
      },
      bases: {},
      fileTrees: { create },
      changeRequests: { list },
    } as unknown as Parameters<typeof publishAirApp>[0];

    const result = await publishAirApp(
      client,
      airAppConfig({ folder: { ...config().folder, nodeId: "node-1" } }),
      files,
    );

    expect(result).toEqual({
      status: "pending",
      merged: false,
      changeRequestId: "cr-already-pending",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("walks every page of in-review ChangeRequests looking for a pending create", async () => {
    const folderNode = node({ metadata: owned("app-root") });
    const create = vi.fn();
    const list = vi
      .fn()
      .mockResolvedValueOnce({
        changeRequests: [{ id: "cr-page-1", operations: [] }],
        nextCursor: "page-2",
      })
      .mockResolvedValueOnce({
        changeRequests: [
          {
            id: "cr-page-2",
            operations: [
              {
                headCommit: {
                  payload: { kind: "create", nodeType: "airapp", slug: "kelly-crm-app" },
                },
              },
            ],
          },
        ],
        nextCursor: null,
      });
    const client = {
      nodes: {
        get: vi
          .fn()
          .mockResolvedValue(asFolder(folderNode, [baseChild({ metadata: owned("contacts") })])),
      },
      bases: {},
      fileTrees: { create },
      changeRequests: { list },
    } as unknown as Parameters<typeof publishAirApp>[0];

    const result = await publishAirApp(
      client,
      airAppConfig({ folder: { ...config().folder, nodeId: "node-1" } }),
      files,
    );

    expect(result).toEqual({ status: "pending", merged: false, changeRequestId: "cr-page-2" });
    expect(list).toHaveBeenNthCalledWith(2, { status: ["in_review"], cursor: "page-2" });
  });

  it("proposes an update as a pending CR when the credential cannot write", async () => {
    const folderNode = node({ metadata: owned("app-root") });
    const listFiles = vi.fn().mockResolvedValue([{ path: "server.js" }, { path: "package.json" }]);
    const createChangeRequest = vi.fn().mockResolvedValue({ id: "cr-update", status: "in_review" });
    const client = {
      nodes: {
        get: vi
          .fn()
          .mockResolvedValue(
            asFolder(folderNode, [
              baseChild({ metadata: owned("contacts") }),
              airAppChild({ metadata: owned("airapp") }),
            ]),
          ),
      },
      bases: {},
      fileTrees: { listFiles, createChangeRequest },
    } as unknown as Parameters<typeof publishAirApp>[0];

    const result = await publishAirApp(
      client,
      airAppConfig({ folder: { ...config().folder, nodeId: "node-1" } }),
      files,
    );

    expect(result).toEqual({ status: "updated", merged: false, changeRequestId: "cr-update" });
    expect(listFiles).toHaveBeenCalledWith({ nodeId: "node-airapp", type: "airapp" });
    expect(createChangeRequest.mock.calls[0][0]).not.toHaveProperty("autoMerge");
    expect(createChangeRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeId: "node-airapp",
        type: "airapp",
        operations: [{ kind: "update", path: "server.js", content: "console.log(1)" }],
      }),
    );
  });

  // The other half of permission-aware publishing, and the half that used to be
  // unreachable: an app whose credential can write to its own Folder publishes
  // live instead of parking its bundle in a review queue nobody is watching.
  it("reports the created node when the server merged the create", async () => {
    const folderNode = node({ metadata: owned("app-root") });
    // A merged `fileTrees.create` returns the NODE, not a change request — there
    // is no CR on that path at all, which is why the result carries `nodeId`.
    const create = vi.fn().mockResolvedValue({ node: { id: "node-airapp" }, materialized: true });
    const list = vi.fn().mockResolvedValue({ changeRequests: [], nextCursor: null });
    const client = {
      nodes: {
        get: vi
          .fn()
          .mockResolvedValue(asFolder(folderNode, [baseChild({ metadata: owned("contacts") })])),
      },
      bases: {},
      fileTrees: { create },
      changeRequests: { list },
    } as unknown as Parameters<typeof publishAirApp>[0];

    const result = await publishAirApp(
      client,
      airAppConfig({ folder: { ...config().folder, nodeId: "node-1" } }),
      files,
    );

    expect(result).toEqual({ status: "created", merged: true, nodeId: "node-airapp" });
  });

  // Regression: `fileTrees.create` accepts `metadata` for exactly this, and the
  // server applies it on both paths — but publishAirApp never sent it. A merged
  // create therefore produced an unstamped node, and the app only recognised
  // it as its own after the next setup run repaired the stamp.
  it.each([
    ["merged", { node: { id: "node-airapp" }, materialized: true }],
    ["proposed", { id: "cr-create", status: "in_review", materialized: false }],
  ])("stamps ownership on the AirApp it creates (%s)", async (_path, response) => {
    const folderNode = node({ metadata: owned("app-root") });
    const create = vi.fn().mockResolvedValue(response);
    const list = vi.fn().mockResolvedValue({ changeRequests: [], nextCursor: null });
    const client = {
      nodes: {
        get: vi
          .fn()
          .mockResolvedValue(asFolder(folderNode, [baseChild({ metadata: owned("contacts") })])),
      },
      bases: {},
      fileTrees: { create },
      changeRequests: { list },
    } as unknown as Parameters<typeof publishAirApp>[0];

    await publishAirApp(
      client,
      airAppConfig({ folder: { ...config().folder, nodeId: "node-1" } }),
      files,
    );

    expect(create.mock.calls[0][0].metadata).toEqual(owned("airapp"));
  });

  it("reports merged:true when the server merged the update", async () => {
    const folderNode = node({ metadata: owned("app-root") });
    const listFiles = vi.fn().mockResolvedValue([{ path: "server.js" }, { path: "package.json" }]);
    // The update path always returns a change request; `status` is what says
    // whether it landed or is waiting.
    const createChangeRequest = vi.fn().mockResolvedValue({ id: "cr-update", status: "merged" });
    const client = {
      nodes: {
        get: vi
          .fn()
          .mockResolvedValue(
            asFolder(folderNode, [
              baseChild({ metadata: owned("contacts") }),
              airAppChild({ metadata: owned("airapp") }),
            ]),
          ),
      },
      bases: {},
      fileTrees: { listFiles, createChangeRequest },
    } as unknown as Parameters<typeof publishAirApp>[0];

    const result = await publishAirApp(
      client,
      airAppConfig({ folder: { ...config().folder, nodeId: "node-1" } }),
      files,
    );

    expect(result).toEqual({ status: "updated", merged: true, changeRequestId: "cr-update" });
  });
});

describe("additive field migration", () => {
  const olderSchema = { ...FIELDS[0] };
  const detailFor = (fields: unknown[]) => ({
    nodeId: "node-base",
    slug: "kelly-crm-contacts-v1",
    name: "Contacts",
    description: "People",
    fields,
  });

  // The double persists ownership stamps, because the SDK re-reads after
  // repairing and reports SCHEMA_INCOMPLETE if the stamp did not stick — a fake
  // that forgets writes fails a correct implementation.
  const migrationClient = (
    initialFields: unknown[],
    fieldRequest: { id?: string; status?: string; materialized?: boolean },
  ) => {
    const stamps = new Map<string, Record<string, unknown>>();
    let upgraded = false;
    const stamped = (source: TestNode) => ({
      ...source,
      metadata: stamps.get(source.id) ?? source.metadata,
    });
    const children = () => [stamped(baseChild()), stamped(airAppChild())];
    const root = () => stamped(node());
    const client = {
      nodes: {
        list: vi.fn(async () => [{ ...root(), children: children() }]),
        get: vi.fn(async () => ({ node: root(), children: children() })),
        createChangeRequest: vi.fn(async () => ({ id: "cr-1", status: "merged" })),
        updateMetadata: vi.fn(
          async ({ nodeId, metadata }: { nodeId: string; metadata: Record<string, unknown> }) => {
            stamps.set(nodeId, metadata);
            return {};
          },
        ),
      },
      bases: {
        get: vi.fn(async () => detailFor(upgraded ? FIELDS : initialFields)),
        fieldChangeRequest: vi.fn(async (_input: Record<string, unknown>) => {
          upgraded = true;
          return fieldRequest;
        }),
      },
    };
    return { client: client as unknown as AirAppProvisioningClient, spies: client };
  };

  it("adds only the declared suffix fields when upgrading an owned older schema", async () => {
    const { client, spies } = migrationClient([olderSchema], { id: "cr-f1", status: "merged" });
    await inspectProvisionedResources(client, airAppConfig()).then((current) =>
      provisionDeclaredResources(client, airAppConfig()).catch(() => current),
    );
    expect(spies.bases.fieldChangeRequest).toHaveBeenCalledTimes(1);
    expect(spies.bases.fieldChangeRequest.mock.calls[0][0]).toMatchObject({
      operation: "create",
      slug: "name",
      baseId: "base-1",
    });
  });

  it("reports an unapproved field upgrade as SETUP_PENDING, naming the request", async () => {
    const { client } = migrationClient([olderSchema], { id: "cr-f9", status: "pending" });
    await expect(provisionDeclaredResources(client, airAppConfig())).rejects.toThrow(
      /SETUP_PENDING.*cr-f9/,
    );
  });

  it("accepts a change request the server merged and materialized in one step", async () => {
    const { client } = migrationClient([olderSchema], { id: "cr-f1", materialized: true });
    await expect(provisionDeclaredResources(client, airAppConfig())).resolves.toBeTruthy();
  });

  it("refuses when the live fields are not a prefix of the declaration", async () => {
    // Renamed, retyped, reordered, or removed — not an upgrade this can reason
    // about, so it must not guess which shape is correct.
    const { client } = migrationClient([{ ...FIELDS[0], type: "longtext" }], {
      id: "cr-f1",
      status: "merged",
    });
    await expect(provisionDeclaredResources(client, airAppConfig())).rejects.toThrow(
      /SETUP_CONFLICT.*cannot be upgraded safely/,
    );
  });

  it("refuses when the live Base has MORE fields than declared", async () => {
    const { client } = migrationClient([...FIELDS, { ...FIELDS[0], slug: "extra" }], {
      id: "cr-f1",
      status: "merged",
    });
    await expect(provisionDeclaredResources(client, airAppConfig())).rejects.toThrow(
      /SETUP_CONFLICT/,
    );
  });

  it("submits nothing when the schema already matches", async () => {
    const { client, spies } = migrationClient(FIELDS, { id: "cr-f1", status: "merged" });
    await provisionDeclaredResources(client, airAppConfig()).catch(() => null);
    expect(spies.bases.fieldChangeRequest).not.toHaveBeenCalled();
  });
});

describe("AirAppFieldDeclaration accepts a hand-authored plain-JS declaration", () => {
  // Real callers write `appConfig` as a literal object in a plain .js config
  // file — no `as const`, no cast. This helper reproduces that: its return
  // type's `type` property is exactly `string`, the same widened inference
  // TypeScript gives a `.js` file's exported object literal. If
  // AirAppFieldDeclaration ever narrows `type` back to the contract's field-type
  // enum, this file stops compiling — `tsc --noEmit` catches it even though
  // vitest itself does not type-check.
  const declareField = (slug: string, name: string, type: string, required: boolean) => ({
    slug,
    name,
    type,
    required,
  });

  it("type-checks and resolves without a cast", () => {
    const declaredConfig: AirAppResourceConfig = {
      appId: "kelly-plain",
      appName: "Kelly Plain",
      schemaVersion: 1,
      folder: { slug: "kelly-plain", name: "Kelly Plain", description: "" },
      bases: [
        {
          key: "contacts",
          slug: "kelly-plain-contacts-v1",
          name: "Contacts",
          description: "",
          fields: [declareField("name", "Name", "text", true)],
        },
      ],
    };
    const result = resolveProvisionedFolder(null, declaredConfig);
    expect(result.missing).toHaveLength(1);
  });
});

describe("binary files in a bundle", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const assetsClient = () => ({
    assets: {
      createUploadUrl: vi.fn(async () => ({
        uploadUrl: "https://upload.example/put",
        storageKey: "key-1",
        publicUrl: "https://cdn.example/icon.png",
        expiresIn: 600,
      })),
      confirm: vi.fn(async () => ({
        success: true,
        attachmentId: "att-1",
        assetId: "ast-1",
        storageKey: "key-1",
        publicUrl: "https://cdn.example/icon.png",
      })),
    },
  });

  it("turns bytes into an assetId and leaves text files alone", async () => {
    const client = assetsClient();
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
    const resolved = await resolveAirAppFileAssets(
      client as never,
      [
        { path: "app/index.html", content: "<html>" },
        { path: "app/icon.png", bytes: PNG, mimeType: "image/png" },
      ],
      fetchImpl as never,
    );

    expect(resolved[0]).toEqual({ path: "app/index.html", content: "<html>" });
    expect(resolved[1]).toEqual({ path: "app/icon.png", assetId: "ast-1", mimeType: "image/png" });
    // The file name the Asset library records is the file's own name, not the
    // whole bundle-relative path.
    expect(client.assets.createUploadUrl).toHaveBeenCalledWith(
      expect.objectContaining({ fileName: "icon.png", mimeType: "image/png" }),
    );
  });

  it("makes no upload calls for a bundle that is all text", async () => {
    const client = assetsClient();
    await resolveAirAppFileAssets(client as never, [{ path: "app/a.js", content: "x" }]);
    expect(client.assets.createUploadUrl).not.toHaveBeenCalled();
  });

  it("builds an assetId operation, not a content one", () => {
    const ops = buildAirAppFileOperations(
      [{ path: "app/icon.png", assetId: "ast-1", mimeType: "image/png" }],
      ["app/icon.png"],
    );
    expect(ops).toEqual([
      { kind: "update", path: "app/icon.png", assetId: "ast-1", mimeType: "image/png" },
    ]);
  });

  it("refuses to silently drop a file whose bytes were never resolved", () => {
    expect(() => buildAirAppFileOperations([{ path: "app/icon.png", bytes: PNG }], [])).toThrow(
      /resolveAirAppFileAssets first/,
    );
  });

  it("says so when the host has no Asset library to back the file", async () => {
    const client = assetsClient();
    client.assets.confirm = vi.fn(async () => ({
      success: true,
      attachmentId: "att-1",
      storageKey: "key-1",
      publicUrl: "https://cdn.example/icon.png",
    })) as never;
    await expect(
      resolveAirAppFileAssets(
        client as never,
        [{ path: "app/icon.png", bytes: PNG, mimeType: "image/png" }],
        (async () => new Response(null, { status: 200 })) as never,
      ),
    ).rejects.toThrow(/no assetId/);
  });
});

/**
 * A Template Center install puts the app in a Folder with a generated slug
 * (`f-<uuid>`), prefixes its Base slugs with that slug, and allows the same
 * template twice in one Space. These pin down that the app finds ITS OWN
 * install from the node it is running as, and never wanders into another
 * install that happens to own the declared slug.
 */
describe("install-folder anchoring (Template Center installs)", () => {
  const INSTALL_ID = "node-install";
  const APP_NODE_ID = "node-app";
  const installFolder = () =>
    node({
      id: INSTALL_ID,
      slug: "f-1b2c3d4e-0000-4000-8000-000000000000",
      name: "Kelly CRM 验收",
      description: "A copy installed from the gallery",
      metadata: { ...owned("app-root"), version: "0.3.1" },
    });
  const installBase = (overrides: Record<string, unknown> = {}) =>
    baseChild({
      id: "node-install-base",
      slug: "f-1b2c3d4e-0000-4000-8000-000000000000-contacts",
      baseId: "base-install",
      metadata: owned("contacts"),
      ...overrides,
    });
  const runningApp = (overrides: Record<string, unknown> = {}) => ({
    node: {
      ...node({ id: APP_NODE_ID, type: "airapp", slug: "kelly-crm-app-2", name: "Kelly CRM" }),
      parentId: INSTALL_ID,
      metadata: { ...owned("kelly-crm-app"), version: "1" },
      ...overrides,
    },
  });
  // An older install (CLI-installed, or from an earlier version) that owns the
  // declared slug — the Folder the bug used to read instead.
  const legacyFolder = () => node({ id: "node-legacy", metadata: owned("app-root") });
  const legacyBase = () =>
    baseChild({ id: "node-legacy-base", baseId: "base-legacy", metadata: owned("contacts") });

  const anchoredClient = (options: { app?: unknown; install?: unknown; appError?: unknown }) => {
    const nodes: Record<string, unknown> = {
      "node-legacy": { node: legacyFolder(), children: [legacyBase()] },
    };
    if (options.install !== undefined) nodes[INSTALL_ID] = options.install;
    const client = {
      nodes: {
        list: vi.fn(async () => [
          { ...node({ id: "root", slug: "root" }), children: [legacyFolder()] },
        ]),
        get: vi.fn(async ({ nodeId, type }: { nodeId: string; type: string }) => {
          if (type === "airapp" && nodeId === APP_NODE_ID) {
            if (options.appError) throw options.appError;
            return options.app ?? runningApp();
          }
          const found = nodes[nodeId];
          if (!found) throw Object.assign(new Error("nope"), { code: "NOT_FOUND" });
          return found;
        }),
      },
      bases: { get: vi.fn(async () => ({})) },
    };
    return { client: client as unknown as AirAppProvisioningClient, spies: client };
  };

  it("resolves a stamped root under a generated slug, and its prefixed Bases by stamp", () => {
    const result = resolveProvisionedFolder(asFolder(installFolder(), [installBase()]), config());
    expect(result.folder).toMatchObject({ nodeId: INSTALL_ID, slug: installFolder().slug });
    expect(result.bases[0]).toMatchObject({
      key: "contacts",
      nodeId: "node-install-base",
      baseId: "base-install",
      slug: "f-1b2c3d4e-0000-4000-8000-000000000000-contacts",
    });
    expect(result.missing).toHaveLength(0);
    expect(result.repairs).toHaveLength(0);
  });

  it("repairs a stale stamp on a renamed Base against the slug it really has", () => {
    const result = resolveProvisionedFolder(
      asFolder(installFolder(), [installBase({ metadata: owned("contacts", 0) })]),
      config(),
    );
    expect(result.repairs).toEqual([
      expect.objectContaining({
        resourceKey: "contacts",
        slug: "f-1b2c3d4e-0000-4000-8000-000000000000-contacts",
      }),
    ]);
  });

  it("still refuses an UNSTAMPED Folder whose slug differs from the declaration", () => {
    expect(() =>
      resolveProvisionedFolder(asFolder(node({ slug: "f-anything" }), [baseChild()]), config()),
    ).toThrow(/SETUP_CONFLICT/);
  });

  it("reads its own install, not the Folder that owns the declared slug", async () => {
    const { client } = anchoredClient({
      install: { node: installFolder(), children: [installBase()] },
    });
    const result = await inspectProvisionedResources(client, config({ airAppNodeId: APP_NODE_ID }));
    expect(result.folder?.nodeId).toBe(INSTALL_ID);
    expect(result.bases.map((base) => base.baseId)).toEqual(["base-install"]);
  });

  it.each([
    ["the running node is another app's", { app: runningApp({ metadata: owned("x") }) }],
    ["the running node belongs to no one", { app: runningApp({ metadata: { version: "1" } }) }],
    ["the app sits at the Space root", { app: runningApp({ parentId: null }) }],
    [
      "the parent is an ordinary Folder, not this app's root",
      { install: { node: node({ id: INSTALL_ID, slug: "notes" }), children: [] } },
    ],
    [
      "the running node cannot be read",
      { appError: Object.assign(new Error("gone"), { code: "NOT_FOUND" }) },
    ],
    [
      "the running node is not readable by this viewer",
      { appError: Object.assign(new Error("no"), { code: "FORBIDDEN" }) },
    ],
    ["the parent Folder cannot be read", {}],
  ])("falls back to the slug lookup when %s", async (_label, options) => {
    const { client } = anchoredClient(options);
    const result = await inspectProvisionedResources(client, config({ airAppNodeId: APP_NODE_ID }));
    expect(result.folder?.nodeId).toBe("node-legacy");
    expect(result.bases.map((base) => base.baseId)).toEqual(["base-legacy"]);
  });

  it("does not swallow a real failure reading the running node", async () => {
    const { client } = anchoredClient({ appError: new Error("socket hang up") });
    await expect(
      inspectProvisionedResources(client, config({ airAppNodeId: APP_NODE_ID })),
    ).rejects.toThrow(/socket hang up/);
  });

  it("never asks for the running node when told not to, or outside a browser", async () => {
    for (const airAppNodeId of [null, undefined]) {
      const { client, spies } = anchoredClient({
        install: { node: installFolder(), children: [installBase()] },
      });
      const result = await inspectProvisionedResources(client, config({ airAppNodeId }));
      expect(result.folder?.nodeId).toBe("node-legacy");
      expect(spies.nodes.get).not.toHaveBeenCalledWith(expect.objectContaining({ type: "airapp" }));
    }
  });

  it("a pinned Folder id still wins over the running node", async () => {
    const { client, spies } = anchoredClient({
      install: { node: installFolder(), children: [installBase()] },
    });
    const result = await inspectProvisionedResources(
      client,
      config({
        airAppNodeId: APP_NODE_ID,
        folder: { ...config().folder, nodeId: "node-legacy" },
      }),
    );
    expect(result.folder?.nodeId).toBe("node-legacy");
    expect(spies.nodes.get).not.toHaveBeenCalledWith(expect.objectContaining({ type: "airapp" }));
  });

  it("upgrades a renamed Base's schema without calling it a stranger", async () => {
    const stamps = new Map<string, Record<string, unknown>>();
    let upgraded = false;
    const withStamp = (source: TestNode) => ({
      ...source,
      metadata: stamps.get(source.id) ?? source.metadata,
    });
    const base = () => withStamp(installBase({ metadata: owned("contacts", 0) }));
    const client = {
      nodes: {
        list: vi.fn(async () => []),
        get: vi.fn(async ({ type }: { type: string }) =>
          type === "airapp"
            ? runningApp()
            : { node: withStamp(installFolder()), children: [base()] },
        ),
        createChangeRequest: vi.fn(async () => ({ id: "cr-1", status: "merged" })),
        updateMetadata: vi.fn(
          async ({ nodeId, metadata }: { nodeId: string; metadata: Record<string, unknown> }) => {
            stamps.set(nodeId, metadata);
            return {};
          },
        ),
      },
      bases: {
        get: vi.fn(async () => ({
          nodeId: "node-install-base",
          slug: "f-1b2c3d4e-0000-4000-8000-000000000000-contacts",
          name: "Contacts",
          description: "People",
          fields: upgraded ? FIELDS : [FIELDS[0]],
        })),
        fieldChangeRequest: vi.fn(async () => {
          upgraded = true;
          return { id: "cr-f", status: "merged" };
        }),
      },
    };
    const result = await provisionDeclaredResources(
      client as unknown as AirAppProvisioningClient,
      config({ airAppNodeId: APP_NODE_ID }),
    );
    expect(result.folder?.nodeId).toBe(INSTALL_ID);
    expect(result.bases[0]?.baseId).toBe("base-install");
    expect(client.bases.fieldChangeRequest).toHaveBeenCalledTimes(1);
    expect(client.nodes.createChangeRequest).not.toHaveBeenCalled();
  });
});
