import { createRouterClient } from "@orpc/server";
import { AssetVOSchema } from "busabase-contract/domains/assets/types";
import { fileTreeFileSchema } from "busabase-contract/domains/filetree/contract";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  type BusabaseContext,
  LOCAL_SPACE_ID,
  runWithAnonymousContext,
  runWithBusabaseContext,
  runWithEmbedContext,
} from "../src/context";
import { busabaseAssets } from "../src/domains/assets/schema/assets";
import { setNodeShare } from "../src/logic/node-share";
import { busabaseRouter } from "../src/router";
import { seedScenario } from "./helpers/seed-scenario";

type Client = ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;

/** Knows two people; every other actor id (an agent, a removed account) is unknown. */
const PEOPLE: Record<string, string> = { alice: "Alice", bob: "Bob" };
const resolveUsers = vi.fn(
  async (ids: string[]) =>
    new Map(
      ids
        .filter((id) => PEOPLE[id])
        .map((id) => [
          id,
          { id, name: PEOPLE[id], email: `${id}@example.com`, image: null, role: "owner" },
        ]),
    ),
);
const as = <T>(actorId: string, fn: () => Promise<T>, extra: Partial<BusabaseContext> = {}) =>
  runWithBusabaseContext(
    { spaceId: LOCAL_SPACE_ID, actorId, isSpaceManager: true, resolveUsers, ...extra },
    fn,
  );

const ALICE = { createdBy: "alice", createdByUser: { id: "alice", name: "Alice", image: null } };
const BOB = { createdBy: "bob", createdByUser: { id: "bob", name: "Bob", image: null } };

describe("who uploaded a file, on the file listings", () => {
  let raw: Client;
  let db: Awaited<ReturnType<typeof seedScenario>>["db"];
  let driveId = "";

  const write = (actorId: string, kind: "create" | "update", path: string, content: string) =>
    as(actorId, () =>
      raw.fileTrees.createChangeRequest({
        nodeId: driveId,
        type: "drive",
        autoMerge: true,
        message: `${kind} ${path}`,
        operations: [{ kind, path, content }],
      } as never),
    );
  const listFiles = async () => {
    const files = await as("alice", () => raw.fileTrees.listFiles({ nodeId: driveId }));
    return new Map(files.map((file) => [file.path, fileTreeFileSchema.parse(file)]));
  };

  beforeAll(async () => {
    ({ db } = await seedScenario("file-uploader-attribution"));
    raw = createRouterClient(busabaseRouter);
    const drive = await as("alice", () =>
      raw.fileTrees.create({
        type: "drive",
        slug: "uploader-drive",
        name: "Uploader Drive",
        autoMerge: true,
      } as never),
    );
    if (!("node" in drive)) throw new Error("expected a created Drive");
    driveId = drive.node.id;
    await write("alice", "create", "alice.md", "from alice");
    await write("bob", "create", "scans/bob.md", "from bob");
    await write("agent-7", "create", "agent.md", "from an agent");
  });

  it("names each file's own uploader in a Drive listing, without email or role", async () => {
    const files = await listFiles();
    expect(files.get("alice.md")).toMatchObject(ALICE);
    expect(files.get("scans/bob.md")).toMatchObject(BOB);
    expect(files.get("scans/bob.md")?.createdByUser).toEqual(BOB.createdByUser);
  });

  it("keeps the actor id when it matches no known user", async () => {
    expect((await listFiles()).get("agent.md")).toMatchObject({
      createdBy: "agent-7",
      createdByUser: null,
    });
  });

  it("answers the same on the folder listing and the node detail", async () => {
    const entries = await as("alice", () =>
      raw.fileTrees.listEntries({ nodeId: driveId, folder: "scans" }),
    );
    expect(entries.files).toEqual([expect.objectContaining({ path: "scans/bob.md", ...BOB })]);
    const detail = await as("alice", () => raw.nodes.get({ nodeId: driveId }));
    if (detail.type !== "drive") throw new Error("expected a Drive");
    expect(detail.files.find((file) => file.path === "scans/bob.md")).toMatchObject(BOB);
  });

  it("answers the same on the Asset library list, detail, and a File node", async () => {
    const assetId = (await listFiles()).get("scans/bob.md")?.assetId ?? "";
    const assets = await as("alice", () => raw.assets.list({ limit: 200 }));
    const listed = assets.find((asset) => asset.id === assetId);
    expect(AssetVOSchema.parse(listed)).toMatchObject(BOB);
    const { asset } = await as("alice", () => raw.assets.get({ assetId }));
    expect(asset).toMatchObject(BOB);
    expect(asset.createdByUser).toEqual(BOB.createdByUser);

    // Alice makes a File node out of Bob's upload: the node is hers, the file is his.
    const fileNode = await as("alice", () =>
      raw.files.create({ assetId, slug: "bobs-scan", name: "Bob's scan", autoMerge: true }),
    );
    if (!("asset" in fileNode)) throw new Error("expected a created File node");
    const detail = await as("alice", () => raw.nodes.get({ nodeId: fileNode.node.id }));
    if (detail.type !== "file") throw new Error("expected a File node");
    expect(detail.asset).toMatchObject(BOB);
    expect(detail.attribution?.createdBy).toBe("alice");
  });

  it("keeps the first uploader when someone replaces the file at the same path", async () => {
    await write("bob", "update", "alice.md", "rewritten by bob");
    expect((await listFiles()).get("alice.md")).toMatchObject(ALICE);
  });

  it("looks people up once per page, not once per file", async () => {
    resolveUsers.mockClear();
    await listFiles();
    expect(resolveUsers).toHaveBeenCalledTimes(1);
    resolveUsers.mockClear();
    await as("alice", () => raw.assets.list({ limit: 200 }));
    expect(resolveUsers).toHaveBeenCalledTimes(1);
  });

  it("tells a guest or an embed link nothing about who uploaded", async () => {
    await as("alice", () => setNodeShare(driveId, { scope: "public", capability: "read" }));
    resolveUsers.mockClear();
    const guest = await runWithAnonymousContext({ spaceId: LOCAL_SPACE_ID, resolveUsers }, () =>
      raw.nodes.get({ nodeId: driveId }),
    );
    if (guest.type !== "drive") throw new Error("expected a Drive");
    const asEmbed = <T>(fn: () => Promise<T>) =>
      runWithEmbedContext({ spaceId: LOCAL_SPACE_ID, actorId: "alice", resolveUsers }, fn);
    const embed = await asEmbed(() => raw.nodes.get({ nodeId: driveId }));
    if (embed.type !== "drive") throw new Error("expected a Drive");
    const embedFolder = await asEmbed(() =>
      raw.fileTrees.listEntries({ nodeId: driveId, folder: "scans" }),
    );
    const files = [...guest.files, ...embed.files, ...embedFolder.files];
    expect(files.length).toBeGreaterThan(3);
    for (const file of files) {
      expect(file).not.toHaveProperty("createdBy");
      expect(file).not.toHaveProperty("createdByUser");
    }
    expect(resolveUsers).not.toHaveBeenCalled();
  });

  it("matches what the database recorded", async () => {
    const files = await listFiles();
    for (const file of files.values()) {
      const [row] = await db
        .select({ createdBy: busabaseAssets.createdBy })
        .from(busabaseAssets)
        .where(eq(busabaseAssets.id, file.assetId));
      expect(file.createdBy).toBe(row?.createdBy);
    }
  });
});
