import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runWithAnonymousContext } from "../src/context";
import { getDb } from "../src/db";
import { busabaseChangeRequests } from "../src/db/schema";
import { createForm } from "../src/domains/form/logic/form-ops";
import * as receipts from "../src/domains/form/logic/submission-receipts";
import { busabaseForms } from "../src/domains/form/schema";
import {
  FORM_SUBMISSION_KEY_CONFLICT_ERROR_CODE,
  FORM_SUBMISSION_LIMIT_REACHED_ERROR_CODE,
} from "../src/domains/form/utils/submission-errors";
import { busabaseRouter } from "../src/router";

describe("Form completion — approximate collection limit and common retries", () => {
  let originalCwd = "";
  let dataDir = "";
  let storageDir = "";
  let client: ReturnType<typeof createRouterClient<typeof busabaseRouter, Record<never, never>>>;
  let baseId = "";
  let sequence = 0;

  const makeForm = async (submitLimit?: number) => {
    const slug = `completion-${++sequence}`;
    const created = await client.nodes.createChangeRequest({
      autoMerge: true,
      operations: [{ kind: "create", nodeType: "form", slug, name: slug }],
    });
    const nodeId = created.mergeSummary?.mergedNodeIds?.[0];
    if (!nodeId) throw new Error("Expected a Form node");
    const form = await createForm({
      nodeId,
      targetBaseId: baseId,
      name: slug,
      bindings: [{ inputName: "title", fieldSlug: "title", required: true }],
      share: {
        isPublic: true,
        anonymousSubmit: true,
        submissionMode: "review",
        ...(submitLimit ? { submitLimit } : {}),
      },
    });
    await client.nodes.share.set({ nodeId, scope: "public", capability: "submit" });
    return { ...form, slug };
  };

  const publicSubmit = (nodeId: string, idempotencyKey?: string, title = "A response") =>
    runWithAnonymousContext({}, () =>
      client.forms.submit({
        nodeId,
        values: { title },
        ...(idempotencyKey ? { idempotencyKey } : {}),
      }),
    );

  const countProposals = async () =>
    (
      await (
        await getDb()
      )
        .select()
        .from(busabaseChangeRequests)
        .where(eq(busabaseChangeRequests.baseId, baseId))
    ).length;

  beforeAll(async () => {
    originalCwd = process.cwd();
    process.chdir(path.resolve(__dirname, "../../../apps/busabase"));
    dataDir = await mkdtemp(path.join(os.tmpdir(), "busabase-completion-db-"));
    storageDir = await mkdtemp(path.join(os.tmpdir(), "busabase-completion-storage-"));
    process.env.PG_DATABASE_URL = `pglite://${dataDir}`;
    process.env.STORAGE_URL = `local:${storageDir}?base_url=/api/test/storage`;
    client = createRouterClient(busabaseRouter);
    const base = await client.bases.create({
      autoMerge: true,
      slug: "completion-responses",
      name: "Completion responses",
      fields: [{ slug: "title", name: "Title", type: "text", required: true }],
    });
    baseId = base.id;
  }, 120_000);

  afterAll(async () => {
    process.chdir(originalCwd);
    await rm(dataDir, { recursive: true, force: true });
    await rm(storageDir, { recursive: true, force: true });
  });

  it("enables another-response only by default on newly created forms", async () => {
    const form = await makeForm();
    expect(form.share.showSubmitAnother).toBe(true);
    const legacy = await client.forms.update({
      nodeId: form.nodeId,
      share: { isPublic: true, anonymousSubmit: true, submissionMode: "review" },
    });
    expect(legacy.share.showSubmitAnother).toBeUndefined();
    expect(
      (await client.forms.getByNode({ nodeId: form.nodeId })).share.showSubmitAnother,
    ).toBeUndefined();
    const disabled = await client.forms.update({
      nodeId: form.nodeId,
      share: { ...legacy.share, showSubmitAnother: false },
    });
    expect(disabled.share.showSubmitAnother).toBe(false);
  });

  it("defaults metadata-materialized forms to another-response without a migration", async () => {
    const created = await client.nodes.createChangeRequest({
      autoMerge: true,
      operations: [
        {
          kind: "create",
          nodeType: "form",
          slug: `materialized-completion-${++sequence}`,
          name: "Materialized completion",
          metadata: {
            targetBaseId: baseId,
            formBindings: [{ inputName: "title", fieldSlug: "title" }],
          },
        },
      ],
    });
    const nodeId = created.mergeSummary?.mergedNodeIds?.[0];
    if (!nodeId) throw new Error("Expected a Form node");
    expect((await client.forms.getByNode({ nodeId })).share.showSubmitAnother).toBe(true);
  });

  it("replays common sequential retries after the collection limit without another quota charge", async () => {
    const form = await makeForm(1);
    const before = await countProposals();
    const responses = [
      await publicSubmit(form.nodeId, "uncertain-response"),
      await publicSubmit(form.slug, "uncertain-response"),
    ];
    expect(responses[1]).toEqual(responses[0]);
    expect(await publicSubmit(form.nodeId, "uncertain-response")).toEqual(responses[0]);
    expect(await countProposals()).toBe(before + 1);
    expect((await client.forms.getByNode({ nodeId: form.nodeId })).submissionCount).toBe(1);
    await expect(publicSubmit(form.nodeId, "intentional-new-response")).rejects.toMatchObject({
      data: { errorCode: FORM_SUBMISSION_LIMIT_REACHED_ERROR_CODE },
    });
  });

  it("keeps the original public receipt after a reviewer merges it, without disclosing a record id", async () => {
    const form = await makeForm(1);
    const result = await publicSubmit(form.nodeId, "public-receipt");
    expect(result).toMatchObject({ status: "pending_review" });
    await client.changeRequests.review({
      changeRequestIds: [result.changeRequestId],
      verdict: "approved",
    });
    await client.changeRequests.merge({ changeRequestIds: [result.changeRequestId] });
    expect(
      (await client.changeRequests.get({ changeRequestId: result.changeRequestId })).status,
    ).toBe("merged");
    const replay = await publicSubmit(form.nodeId, "public-receipt");
    expect(replay).toEqual(result);
    expect(replay.recordId).toBeUndefined();
  });

  it("replays a member's original merged result and leaves only one materialized record", async () => {
    const form = await makeForm(1);
    const before = (await client.records.list({ baseId })).records.length;
    const input = {
      nodeId: form.nodeId,
      idempotencyKey: "member-retry",
      values: { title: "Writer" },
    };
    const result = await client.forms.submit(input);
    expect(result.status).toBe("merged");
    expect(result.recordId).toBeTruthy();
    expect(await client.forms.submit(input)).toEqual(result);
    expect((await client.records.list({ baseId })).records).toHaveLength(before + 1);
  });

  it("does not bind a failed validation to a key or consume quota", async () => {
    const form = await makeForm(1);
    const before = await countProposals();
    await expect(publicSubmit(form.nodeId, "correctable", "")).rejects.toThrow(/required/i);
    expect(await countProposals()).toBe(before);
    expect((await client.forms.getByNode({ nodeId: form.nodeId })).submissionCount).toBe(0);
    expect((await publicSubmit(form.nodeId, "correctable", "Corrected answer")).status).toBe(
      "pending_review",
    );
  });

  it("accepts an intentional new response with a fresh key on the same form", async () => {
    const form = await makeForm();
    const first = await publicSubmit(form.nodeId, "response-one");
    const another = await publicSubmit(form.nodeId, "response-two");
    expect(another.changeRequestId).not.toBe(first.changeRequestId);
    expect((await client.forms.getByNode({ nodeId: form.nodeId })).submissionCount).toBe(2);
  });

  it("rejects an accepted key with different answers rather than pretending the edits were saved", async () => {
    const form = await makeForm();
    const result = await publicSubmit(form.nodeId, "changed-answer", "Original");
    await expect(
      publicSubmit(form.nodeId, "changed-answer", "Edited after timeout"),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      data: { errorCode: FORM_SUBMISSION_KEY_CONFLICT_ERROR_CODE },
    });
    expect(await publicSubmit(form.nodeId, "changed-answer", "Original")).toEqual(result);
    expect((await client.forms.getByNode({ nodeId: form.nodeId })).submissionCount).toBe(1);
    const proposal = await client.changeRequests.get({ changeRequestId: result.changeRequestId });
    expect(proposal.operations[0]?.headCommit.payload.title).toBe("Original");
  });

  it("replays structurally identical JSON even if object key order changes", async () => {
    const form = await makeForm(1);
    const first = await runWithAnonymousContext({}, () =>
      client.forms.submit({
        nodeId: form.nodeId,
        idempotencyKey: "json-order",
        values: { title: "Same answer", unbound: { first: 1, second: [2, { a: 1, b: 2 }] } },
      }),
    );
    const replay = await runWithAnonymousContext({}, () =>
      client.forms.submit({
        nodeId: form.nodeId,
        idempotencyKey: "json-order",
        values: { unbound: { second: [2, { b: 2, a: 1 }], first: 1 }, title: "Same answer" },
      }),
    );
    expect(replay).toEqual(first);
    expect((await client.forms.getByNode({ nodeId: form.nodeId })).submissionCount).toBe(1);
  });

  it("rejects an unrelated Base mutation that preempted the same namespaced key", async () => {
    const form = await makeForm(1);
    await client.bases.createChangeRequest({
      baseId,
      fields: { title: "An unrelated Base write" },
      idempotencyKey: receipts.formSubmissionKey(form.id, "preempted"),
      autoMerge: false,
    });
    await expect(
      client.forms.submit({
        nodeId: form.nodeId,
        values: { title: "A new form answer" },
        idempotencyKey: "preempted",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await client.forms.getByNode({ nodeId: form.nodeId })).submissionCount).toBe(0);
  });

  it("keeps a reused browser key isolated between forms writing into the same Base", async () => {
    const first = await makeForm();
    const second = await makeForm();
    const a = await publicSubmit(first.nodeId, "same-browser-key");
    const b = await publicSubmit(second.nodeId, "same-browser-key");
    expect(a.changeRequestId).not.toBe(b.changeRequestId);
    expect((await client.forms.getByNode({ nodeId: first.nodeId })).submissionCount).toBe(1);
    expect((await client.forms.getByNode({ nodeId: second.nodeId })).submissionCount).toBe(1);
  });

  it("does not let a receipt bypass a revoked public share", async () => {
    const form = await makeForm();
    await publicSubmit(form.nodeId, "revoked-replay");
    await client.nodes.share.disable({ nodeId: form.nodeId });
    await expect(publicSubmit(form.nodeId, "revoked-replay")).rejects.toThrow(
      /anonymous|not found|public/i,
    );
  });

  it("keeps old API callers without retry keys compatible and enforces bounded keys", async () => {
    const form = await makeForm();
    const a = await publicSubmit(form.nodeId);
    const b = await publicSubmit(form.nodeId);
    expect(a.changeRequestId).not.toBe(b.changeRequestId);
    await expect(publicSubmit(form.nodeId, "x".repeat(129))).rejects.toThrow();
    expect((await client.forms.getByNode({ nodeId: form.nodeId })).submissionCount).toBe(2);
    const [stored] = await (await getDb())
      .select()
      .from(busabaseForms)
      .where(eq(busabaseForms.id, form.id));
    expect(stored?.submissionCount).toBe(2);
  });
});
