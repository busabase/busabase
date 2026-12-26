import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { storage } from "openlib/storage";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getDb } from "../src/db";
import { searchBusabase } from "../src/logic/search";
import { busabaseRouter } from "../src/router";

/**
 * Running out of time on ONE step of a file search costs that step's rows only.
 *
 * In a space with 148k mounted files the file-name lookup timed out on every
 * search, and the whole request failed with it, although the text match had
 * already found the file: an invoice number indexed in a PDF could not be
 * found at all (2026-12-24).
 *
 * PGlite ignores `statement_timeout`, so the steps fail here with the error
 * PostgreSQL raises for a cancelled statement.
 */
const slow = vi.hoisted(() => ({ names: false, coverage: false }));
/**
 * A clock the steps below push forward by the time they pretend to take. The
 * file-name statement runs until whatever `statement_timeout` it was given.
 */
const clock = vi.hoisted(() => ({
  on: false,
  offset: 0,
  textMatchMs: 0,
  recentFilesMs: 0,
  nodeHealMs: 0,
  statementTimeoutMs: 0,
  nameTimeouts: [] as number[],
  onNodeHeal: undefined as (() => void) | undefined,
}));
const cancelled = () =>
  Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });

vi.mock("../src/domains/assets/schema/file-identity-expression", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/domains/assets/schema/file-identity-expression")>();
  return {
    ...actual,
    fileRecencyWorkspace: (...args: Parameters<typeof actual.fileRecencyWorkspace>) => {
      if (slow.names) throw cancelled();
      if (clock.on) clock.offset += clock.recentFilesMs;
      return actual.fileRecencyWorkspace(...args);
    },
    fileIdentityText: (...args: Parameters<typeof actual.fileIdentityText>) => {
      if (clock.on) {
        clock.nameTimeouts.push(clock.statementTimeoutMs);
        clock.offset += clock.statementTimeoutMs;
        throw cancelled();
      }
      return actual.fileIdentityText(...args);
    },
  };
});
vi.mock("../src/domains/assets/logic/asset-text-search-logic", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/domains/assets/logic/asset-text-search-logic")>();
  return {
    ...actual,
    matchAssetTextAssetIds: async (...args: Parameters<typeof actual.matchAssetTextAssetIds>) => {
      const match = await actual.matchAssetTextAssetIds(...args);
      if (clock.on) clock.offset += clock.textMatchMs;
      return match;
    },
    assetTextCoverageGap: (...args: Parameters<typeof actual.assetTextCoverageGap>) =>
      slow.coverage ? Promise.reject(cancelled()) : actual.assetTextCoverageGap(...args),
  };
});
vi.mock("../src/logic/search-self-heal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/logic/search-self-heal")>();
  return {
    ...actual,
    healNodeProjections: async (...args: Parameters<typeof actual.healNodeProjections>) => {
      const complete = await actual.healNodeProjections(...args);
      if (clock.on) {
        clock.offset += clock.nodeHealMs;
        clock.onNodeHeal?.();
      }
      return complete;
    },
  };
});

const client = createRouterClient(busabaseRouter);

describe("file search when one step runs out of time", () => {
  const originalCwd = process.cwd();
  let tempDir = "";

  beforeAll(async () => {
    process.chdir(path.resolve(__dirname, "../../../apps/busabase"));
    tempDir = await mkdtemp(path.join(os.tmpdir(), "busabase-name-timeout-"));
    vi.stubEnv("PG_DATABASE_URL", `pglite://${path.join(tempDir, "db")}`);
    vi.stubEnv("STORAGE_URL", `local:${path.join(tempDir, "storage")}?base_url=/api/test/storage`);

    const bytes = Buffer.from("%PDF fixture");
    const file = {
      fileName: "telecom-invoice.pdf",
      mimeType: "application/pdf",
      sizeBytes: bytes.length,
      contentHash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    };
    const { storageKey } = await client.assets.createUploadUrl(file);
    await storage.uploadFileToKey(bytes, storageKey, file.mimeType);
    const { assetId } = await client.assets.confirm({ ...file, storageKey });
    if (!assetId) throw new Error("Missing asset id");
    await client.nodes.createChangeRequest({
      autoMerge: true,
      operations: [
        {
          kind: "create",
          nodeType: "file",
          name: "Telecom invoice",
          slug: "telecom-invoice",
          metadata: { assetId },
        },
      ],
    });
    await client.assets.putText({ assetId, text: "Invoice number 90001234500067890001" });
  }, 60_000);

  afterAll(async () => {
    await closeDb();
    process.chdir(originalCwd);
    vi.unstubAllEnvs();
    await rm(tempDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    slow.names = false;
    slow.coverage = false;
  });

  const search = (query: string, mode: "quick" | "full") =>
    client.search({ query, sources: ["files"], mode });

  it("answers completely when nothing is slow", async () => {
    const answer = await search("90001234500067890001", "full");
    expect(answer.results).toHaveLength(1);
    expect(answer.contentTruncated).toBe(false);
  });

  it("keeps the text matches when the file-name lookup times out, and says so", async () => {
    slow.names = true;
    const answer = await search("90001234500067890001", "full");
    expect(answer.results).toHaveLength(1);
    expect(answer.results[0]?.body).toContain("90001234500067890001");
    expect(answer.contentTruncated).toBe(true);
  });

  it("does not present a timed-out file-name lookup as an empty answer", async () => {
    slow.names = true;
    await expect(search("nosuchfileanywhere", "full")).rejects.toMatchObject({ code: "TIMEOUT" });
    await expect(search("telecom", "quick")).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("answers a finished search whose coverage check times out, as maybe incomplete", async () => {
    slow.coverage = true;
    expect((await search("telecom", "full")).results).toHaveLength(1);
    expect(await search("nosuchfileanywhere", "full")).toMatchObject({
      results: [],
      contentTruncated: true,
    });
  });

  describe("with a clock that moves", () => {
    beforeEach(async () => {
      Object.assign(clock, {
        on: true,
        offset: 0,
        textMatchMs: 1_350,
        recentFilesMs: 700,
        nodeHealMs: 0,
        nameTimeouts: [],
        onNodeHeal: undefined,
      });
      const realNow = Date.now.bind(Date);
      vi.spyOn(Date, "now").mockImplementation(() => realNow() + clock.offset);
      const db = await getDb();
      const transaction = db.transaction.bind(db);
      const dialect = new PgDialect();
      vi.spyOn(db, "transaction").mockImplementation((run, ...rest) =>
        transaction(
          (tx) => {
            const execute = tx.execute.bind(tx);
            tx.execute = ((query: SQL) => {
              const { sql: text, params } = dialect.sqlToQuery(query);
              if (text.includes("set_config('statement_timeout'")) {
                clock.statementTimeoutMs = Number.parseInt(String(params[0]), 10);
              }
              return execute(query);
            }) as typeof tx.execute;
            return run(tx);
          },
          ...rest,
        ),
      );
    });

    afterEach(() => {
      clock.on = false;
      vi.restoreAllMocks();
    });

    it("leaves the second file-name statement only the time that is left", async () => {
      const answer = await search("90001234500067890001", "full");
      expect(answer.results).toHaveLength(1);
      expect(answer.contentTruncated).toBe(true);
      // 5,000 - 2,500 kept for the text match and the answer - 700, less real time spent.
      expect(clock.nameTimeouts).toHaveLength(1);
      expect(clock.nameTimeouts[0]).toBeLessThanOrEqual(1_800);
      expect(clock.offset).toBeLessThanOrEqual(4_500);
    });

    it("keeps files the recent-files statement already read", async () => {
      const answer = await search("telecom", "full");
      expect(answer.results).toHaveLength(1);
      expect(answer.contentTruncated).toBe(true);
    });

    // "合同" in a space with thousands of contracts: the text match used up the
    // request, and the names that would have filled the page were never read.
    it("answers from names when the text match uses up the request", async () => {
      clock.textMatchMs = 4_600;
      clock.recentFilesMs = 0;
      const answer = await search("telecom", "full");
      expect(answer.results).toHaveLength(1);
      expect(answer.contentTruncated).toBe(true);
    });

    it("keeps the found file when the node search after it has no time left", async () => {
      clock.nodeHealMs = 1_000;
      const answer = await client.search({
        query: "90001234500067890001",
        sources: ["files", "nodes"],
        mode: "full",
      });
      expect(answer.results).toHaveLength(1);
      expect(answer.contentTruncated).toBe(true);
    });

    it("still stops for a canceled request with matches in hand", async () => {
      const controller = new AbortController();
      clock.nodeHealMs = 1_000;
      clock.onNodeHeal = () => controller.abort();
      await expect(
        searchBusabase(
          { query: "90001234500067890001", sources: ["files", "nodes"], mode: "full" },
          { signal: controller.signal },
        ),
      ).rejects.toMatchObject({ code: "CLIENT_CLOSED_REQUEST" });
    });
  });
});
