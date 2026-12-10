import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runWithAnonymousContext, runWithMemberContext } from "../src/context";
import { closeDb, getDb } from "../src/db";
import {
  busabaseChangeRequests,
  busabaseCommits,
  busabaseFieldValues,
  busabaseOperations,
  busabaseReviews,
} from "../src/db/schema";
import { runWithFormSubmissionMergeAuthorization } from "../src/domains/form/logic/merge-authorization";
import * as receipts from "../src/domains/form/logic/submission-receipts";
import * as commitStore from "../src/logic/commits";
import * as fieldProjection from "../src/logic/field-values";
import { getEffectiveNodeLevel } from "../src/logic/node-acl";
import { busabaseRouter } from "../src/router";

describe("public Form submission mode — real database and router", () => {
  const client = createRouterClient(busabaseRouter);
  let originalCwd = "";
  let dataDir = "";
  let storageDir = "";
  let baseId = "";
  let baseNodeId = "";
  let sequence = 0;

  const makeForm = async (submissionMode?: "direct" | "review") => {
    const slug = `submission-mode-${++sequence}`;
    const created = await client.nodes.createChangeRequest({
      autoMerge: true,
      operations: [{ kind: "create", nodeType: "form", slug, name: slug }],
    });
    const nodeId = created.mergeSummary?.mergedNodeIds?.[0];
    if (!nodeId) throw new Error("Form creation failed");
    const form = await client.forms.create({
      nodeId,
      targetBaseId: baseId,
      name: slug,
      bindings: [{ inputName: "title", fieldSlug: "title", required: true }],
      share: {
        isPublic: true,
        anonymousSubmit: true,
        ...(submissionMode ? { submissionMode } : {}),
      },
    });
    await client.nodes.share.set({ nodeId, scope: "public", capability: "submit" });
    return form;
  };
  const submit = (nodeId: string, key = `response-${++sequence}`) =>
    runWithAnonymousContext({}, () =>
      client.forms.submit({ nodeId, values: { title: key }, idempotencyKey: key }),
    );
  const countRecords = async () =>
    (await client.records.list({ baseId, limit: 100 })).records.length;

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(path.resolve(__dirname, "../../../apps/busabase"));
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-mode-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-mode-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    const base = await client.bases.create({
      autoMerge: true,
      slug: "public-survey-responses",
      name: "Public survey responses",
      fields: [{ slug: "title", name: "Title", type: "text", required: true }],
    });
    baseId = base.id;
    baseNodeId = base.nodeId;
  }, 120_000);
  afterAll(async () => {
    await closeDb();
    process.chdir(originalCwd);
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    await rm(dataDir, { recursive: true, force: true });
    await rm(storageDir, { recursive: true, force: true });
  });

  it("saves a legacy form response immediately without granting Base access", async () => {
    const form = await makeForm();
    expect(form.share.submissionMode).toBeUndefined();
    const before = await countRecords();
    const result = await submit(form.nodeId);
    expect(result.status).toBe("merged");
    expect(result.recordId).toBeUndefined();
    expect(await countRecords()).toBe(before + 1);
    const proposal = await client.changeRequests.get({ changeRequestId: result.changeRequestId });
    expect(proposal.status).toBe("merged");
    expect(proposal.submittedBy).toBe("anonymous");
    const [review] = await (await getDb())
      .select()
      .from(busabaseReviews)
      .where(eq(busabaseReviews.changeRequestId, result.changeRequestId));
    expect(review?.reviewerId).toBe("system:form-submission");
    await runWithAnonymousContext({}, async () => {
      expect(await getEffectiveNodeLevel(baseNodeId)).toBeNull();
      await expect(client.bases.get({ baseId })).rejects.toThrow(/not found/i);
      await expect(
        client.changeRequests.merge({ changeRequestIds: [result.changeRequestId] }),
      ).rejects.toThrow();
    });
  });

  it("queues review-mode responses and leaves the Base unchanged", async () => {
    const form = await makeForm("review");
    const before = await countRecords();
    const result = await submit(form.nodeId);
    expect(result.status).toBe("pending_review");
    expect(await countRecords()).toBe(before);
    expect(
      (await client.changeRequests.get({ changeRequestId: result.changeRequestId })).status,
    ).toBe("in_review");
  });

  it("announces direct responses without creating review notifications", async () => {
    const form = await makeForm("direct");
    const events: string[] = [];
    await runWithAnonymousContext(
      {
        onNotificationEvent: (event) => {
          events.push(event.kind);
        },
      },
      () => client.forms.submit({ nodeId: form.nodeId, values: { title: "Public response" } }),
    );
    expect(events).toContain("node.changed");
    expect(events).not.toContain("change_request.pending_review");
    expect(events).not.toContain("change_request.reviewed");
  });

  it("keeps explicit review when an older client updates other share settings", async () => {
    const form = await makeForm("review");
    const updated = await client.forms.update({
      nodeId: form.nodeId,
      share: { isPublic: true, anonymousSubmit: true, submitLimit: 100 },
    });
    expect(updated.share.submissionMode).toBe("review");
    expect((await submit(form.nodeId)).status).toBe("pending_review");
  });

  it("does not force member submissions into review mode", async () => {
    const form = await makeForm("review");
    const result = await client.forms.submit({
      nodeId: form.nodeId,
      values: { title: "Internal member" },
    });
    expect(result.status).toBe("merged");
    expect(result.recordId).toBeTruthy();
  });

  it("replays the original result across mode changes without duplicate records", async () => {
    const form = await makeForm();
    const before = await countRecords();
    const direct = await submit(form.nodeId, "stable-direct");
    await client.forms.update({
      nodeId: form.nodeId,
      share: { ...form.share, submissionMode: "review" },
    });
    expect(await submit(form.nodeId, "stable-direct")).toEqual(direct);
    expect(await countRecords()).toBe(before + 1);
    const review = await submit(form.nodeId, "stable-review");
    await client.forms.update({
      nodeId: form.nodeId,
      share: { ...form.share, submissionMode: "direct" },
    });
    expect(await submit(form.nodeId, "stable-review")).toEqual(review);
    expect(review.status).toBe("pending_review");
    expect(await countRecords()).toBe(before + 1);
  });

  it("collapses concurrent retries of the same response into one record and one count", async () => {
    const form = await makeForm();
    const before = await countRecords();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => submit(form.nodeId, "same-response-at-once")),
    );
    expect(results.every((result) => result.status === "merged")).toBe(true);
    expect(new Set(results.map((result) => result.changeRequestId)).size).toBe(1);
    expect(await countRecords()).toBe(before + 1);
    expect((await client.forms.getByNode({ nodeId: form.nodeId })).submissionCount).toBe(1);
  });

  it("recovers a merged response after receipt persistence failed without counting twice", async () => {
    const form = await makeForm();
    const before = await countRecords();
    const persist = vi
      .spyOn(receipts, "saveFormSubmissionReceipt")
      .mockRejectedValueOnce(new Error("Simulated lost receipt"));
    try {
      await expect(submit(form.nodeId, "lost-receipt")).rejects.toThrow(/lost receipt/i);
    } finally {
      persist.mockRestore();
    }
    expect(await countRecords()).toBe(before + 1);
    const result = await submit(form.nodeId, "lost-receipt");
    expect(result.status).toBe("merged");
    expect(await submit(form.nodeId, "lost-receipt")).toEqual(result);
    expect(await countRecords()).toBe(before + 1);
    expect((await client.forms.getByNode({ nodeId: form.nodeId })).submissionCount).toBe(1);
  });

  it("resumes a direct response after its merge failed instead of reporting pending review", async () => {
    const form = await makeForm();
    const before = await countRecords();
    await expect(
      runWithAnonymousContext(
        {
          creationLimit: {
            check: async () => {},
            guard: async () => {
              throw new Error("Temporary merge interruption");
            },
          },
        },
        () =>
          client.forms.submit({
            nodeId: form.nodeId,
            values: { title: "resume-direct" },
            idempotencyKey: "resume-direct",
          }),
      ),
    ).rejects.toThrow(/merge interruption/i);
    expect(await countRecords()).toBe(before);
    await client.forms.update({
      nodeId: form.nodeId,
      share: { ...form.share, submissionMode: "review" },
    });
    const result = await submit(form.nodeId, "resume-direct");
    expect(result.status).toBe("merged");
    expect(await countRecords()).toBe(before + 1);
    expect((await client.forms.getByNode({ nodeId: form.nodeId })).submissionCount).toBe(1);
    expect((await submit(form.nodeId, "a-new-response-after-review-enabled")).status).toBe(
      "pending_review",
    );
  });

  it.each(["commit", "projection"] as const)(
    "rolls back an interrupted %s preparation and safely retries the same response key",
    async (stage) => {
      const form = await makeForm();
      const db = await getDb();
      const ledgerCounts = async () => ({
        proposals: (
          await db
            .select()
            .from(busabaseChangeRequests)
            .where(eq(busabaseChangeRequests.baseId, baseId))
        ).length,
        commits: (await db.select().from(busabaseCommits).where(eq(busabaseCommits.baseId, baseId)))
          .length,
        operations: (
          await db.select().from(busabaseOperations).where(eq(busabaseOperations.baseId, baseId))
        ).length,
        projections: (
          await db.select().from(busabaseFieldValues).where(eq(busabaseFieldValues.baseId, baseId))
        ).length,
      });
      const before = await ledgerCounts();
      const countBefore = await countRecords();
      const originalCommit = commitStore.insertCommit;
      const originalProjection = fieldProjection.projectCommitFields;
      const failure =
        stage === "commit"
          ? vi.spyOn(commitStore, "insertCommit").mockImplementationOnce(async (...args) => {
              await originalCommit(...args);
              throw new Error("Interrupted Form preparation");
            })
          : vi
              .spyOn(fieldProjection, "projectCommitFields")
              .mockImplementationOnce(async (input) => {
                await originalProjection(input);
                throw new Error("Interrupted Form preparation");
              });
      try {
        await expect(submit(form.nodeId, `prepare-${stage}`)).rejects.toThrow(
          /interrupted Form preparation/i,
        );
      } finally {
        failure.mockRestore();
      }
      expect(await ledgerCounts()).toEqual(before);
      expect(await countRecords()).toBe(countBefore);
      expect((await client.forms.getByNode({ nodeId: form.nodeId })).submissionCount).toBe(0);
      const recovered = await submit(form.nodeId, `prepare-${stage}`);
      expect(recovered.status).toBe("merged");
      expect(await submit(form.nodeId, `prepare-${stage}`)).toEqual(recovered);
      expect(await countRecords()).toBe(countBefore + 1);
      expect((await client.forms.getByNode({ nodeId: form.nodeId })).submissionCount).toBe(1);
    },
  );

  it("requires management of the target Base to change the public policy", async () => {
    const form = await makeForm("review");
    await client.nodes.principals.add({
      nodeId: form.nodeId,
      principalType: "user",
      principalId: "form-only-manager",
      role: "manage",
    });
    await expect(
      runWithMemberContext(
        {
          actorId: "form-only-manager",
          isSpaceManager: false,
          permissionLevel: "read",
          restrictedVisibility: false,
        },
        () =>
          client.forms.update({
            nodeId: form.nodeId,
            share: { ...form.share, submissionMode: "direct" },
          }),
      ),
    ).rejects.toThrow(/manage/i);
    expect((await client.forms.getByNode({ nodeId: form.nodeId })).share.submissionMode).toBe(
      "review",
    );
    const privateForm = await makeForm();
    await client.forms.update({
      nodeId: privateForm.nodeId,
      share: { isPublic: false, anonymousSubmit: true },
    });
    await client.nodes.principals.add({
      nodeId: privateForm.nodeId,
      principalType: "user",
      principalId: "form-only-manager",
      role: "manage",
    });
    await expect(
      runWithMemberContext(
        {
          actorId: "form-only-manager",
          isSpaceManager: false,
          permissionLevel: "read",
          restrictedVisibility: false,
        },
        () =>
          client.forms.update({
            nodeId: privateForm.nodeId,
            share: { isPublic: true, anonymousSubmit: true },
          }),
      ),
    ).rejects.toThrow(/manage/i);
    expect((await client.forms.getByNode({ nodeId: privateForm.nodeId })).share.isPublic).toBe(
      false,
    );
  });

  it("cannot use the Form capability to approve another pending response", async () => {
    const form = await makeForm("review");
    const pending = await submit(form.nodeId);
    await client.forms.update({
      nodeId: form.nodeId,
      share: { ...form.share, submissionMode: "direct" },
    });
    await expect(
      runWithAnonymousContext({}, () =>
        runWithFormSubmissionMergeAuthorization(
          "another-form",
          baseId,
          pending.changeRequestId,
          async () => undefined,
        ),
      ),
    ).rejects.toThrow(/cannot be saved directly/i);
  });

  it.each(["record_update", "unbound_field"] as const)(
    "rejects a crafted %s operation before granting the Form merge capability",
    async (kind) => {
      const form = await makeForm("review");
      const pending = await submit(form.nodeId);
      await client.forms.update({
        nodeId: form.nodeId,
        share: { ...form.share, submissionMode: "direct" },
      });
      const db = await getDb();
      const [operation] = await db
        .select()
        .from(busabaseOperations)
        .where(eq(busabaseOperations.changeRequestId, pending.changeRequestId));
      if (!operation) throw new Error("Missing test operation");
      if (kind === "record_update") {
        await db
          .update(busabaseOperations)
          .set({ operation: "record_update" })
          .where(eq(busabaseOperations.id, operation.id));
      } else {
        await db
          .update(busabaseCommits)
          .set({ payload: { title: "Title", unbound: "Cannot be written by this Form" } })
          .where(eq(busabaseCommits.id, operation.headCommitId));
      }
      await expect(
        runWithAnonymousContext({}, () =>
          runWithFormSubmissionMergeAuthorization(
            form.nodeId,
            baseId,
            pending.changeRequestId,
            async () => undefined,
          ),
        ),
      ).rejects.toThrow(/cannot be saved directly/i);
    },
  );

  it("leaves no proposal when the plan refuses direct collection, then allows a safe retry", async () => {
    const form = await makeForm();
    const before = await countRecords();
    const db = await getDb();
    const countProposals = async () =>
      (
        await db
          .select()
          .from(busabaseChangeRequests)
          .where(eq(busabaseChangeRequests.baseId, baseId))
      ).length;
    const proposalsBefore = await countProposals();
    await expect(
      runWithAnonymousContext(
        {
          creationLimit: {
            check: async () => {
              throw new Error("Record allowance reached");
            },
            guard: async () => {
              throw new Error("Record allowance reached");
            },
          },
        },
        () =>
          client.forms.submit({
            nodeId: form.nodeId,
            values: { title: "retry-after-quota" },
            idempotencyKey: "retry-after-quota",
          }),
      ),
    ).rejects.toThrow(/allowance/i);
    expect(await countProposals()).toBe(proposalsBefore);
    expect(await countRecords()).toBe(before);
    const result = await submit(form.nodeId, "retry-after-quota");
    expect(result.status).toBe("merged");
    expect(await submit(form.nodeId, "retry-after-quota")).toEqual(result);
    expect(await countRecords()).toBe(before + 1);
  });

  it("collects concurrent direct responses without filling the review queue", async () => {
    const form = await makeForm("direct");
    const before = await countRecords();
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, index) => submit(form.nodeId, `concurrent-${index}`)),
    );
    expect(results.every((result) => result.status === "merged")).toBe(true);
    expect(await countRecords()).toBe(before + 12);
    const pending = await (await getDb())
      .select()
      .from(busabaseChangeRequests)
      .where(
        and(
          eq(busabaseChangeRequests.baseId, baseId),
          eq(busabaseChangeRequests.status, "in_review"),
        ),
      );
    expect(
      pending.filter((proposal) => proposal.sourceMeta.formSubmissionOrigin === form.nodeId),
    ).toHaveLength(0);
    expect((await client.forms.getByNode({ nodeId: form.nodeId })).submissionCount).toBe(12);
  });
});
