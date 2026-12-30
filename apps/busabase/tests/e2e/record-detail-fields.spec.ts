import type { BaseVO, RecordVO } from "busabase-contract/types";
import { expect, json, test, unique } from "./_fixtures";

test("Record Detail renders schema fields once and in order after the primary field", async ({
  page,
  request,
}) => {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const baseSlug = `record-detail-fields-${suffix}`;
  const primaryValue = unique("/records/non-title-primary");
  const descriptionValue = unique("Description rendered as a regular field");
  const longTextValue = unique("L".repeat(220));
  const base = await json<BaseVO>(
    await request.post("/api/v1/bases", {
      data: {
        autoMerge: true,
        description: "Playwright coverage for schema-driven Record Detail fields.",
        fields: [
          { name: "Path", required: true, slug: "path", type: "text" },
          { name: "Description", slug: "description", type: "text" },
          { name: "Category", slug: "category", type: "text" },
          { name: "Body", slug: "body", type: "markdown" },
          { name: "Status", slug: "status", type: "text" },
          { name: "Notes", slug: "notes", type: "longtext" },
          { name: "Subject", slug: "subject", type: "text" },
        ],
        name: unique("Record Detail Fields"),
        slug: baseSlug,
      },
    }),
  );
  const record = await json<RecordVO>(
    await request.post(`/api/v1/bases/${base.id}/change-requests`, {
      data: {
        autoMerge: true,
        fields: {
          body: "## Markdown body",
          category: "Schema order",
          description: descriptionValue,
          notes: "Long-text notes",
          path: primaryValue,
          status: longTextValue,
          subject: "A field named subject is still a regular field",
        },
        message: "Create schema-order Record Detail fixture",
        submittedBy: "playwright",
      },
    }),
  );

  await page.goto(`/dashboard/base/${base.slug}/${record.id}`);
  await expect(page.getByRole("heading", { level: 1, name: primaryValue })).toBeVisible({
    timeout: 45_000,
  });

  const renderedFields = page.locator("[data-record-field-slug]");
  await expect(renderedFields).toHaveCount(base.fields.length - 1);
  await expect
    .poll(() =>
      renderedFields.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("data-record-field-slug")),
      ),
    )
    .toEqual(["description", "category", "body", "status", "notes", "subject"]);

  await expect(page.locator('[data-record-field-slug="path"]')).toHaveCount(0);
  await expect(page.getByText(descriptionValue, { exact: true })).toHaveCount(1);
  await expect(page.locator('[data-record-field-slug="status"]')).toContainText(longTextValue);
  await expect(page.locator('[data-record-field-slug="subject"]')).toContainText(
    "A field named subject is still a regular field",
  );
});

test("a conflicting detail edit shows the saved choice and retries from that version", async ({
  page,
  request,
}) => {
  const base = await json<BaseVO>(
    await request.post("/api/v1/bases", {
      data: {
        name: unique("Review tasks"),
        slug: unique("choice-conflict").replaceAll(" ", "-"),
        autoMerge: true,
        fields: [
          { name: "Task", slug: "task", type: "text", required: true },
          {
            name: "Status",
            slug: "status",
            type: "select",
            options: {
              choices: [
                { id: "chc_review", name: "Review" },
                { id: "chc_approved", name: "Approved" },
                { id: "chc_revise", name: "Revise" },
              ],
            },
          },
        ],
      },
    }),
  );
  const record = await json<RecordVO>(
    await request.post(`/api/v1/bases/${base.id}/change-requests`, {
      data: {
        autoMerge: true,
        message: "Start review",
        fields: { task: "Review export", status: "chc_review" },
      },
    }),
  );

  // The failed save itself must recover the latest value even without a live event.
  await page.route("**/api/rpc/live/subscribe", (route) => route.abort());
  await page.goto(`/dashboard/base/${base.slug}/${record.id}`);
  const status = page.getByRole("button", { name: "Status", exact: true });
  await expect(status).toHaveText("Review", { timeout: 45_000 });
  await status.click();
  const revise = page.getByRole("option", { name: "Revise" });
  await expect(revise).toBeVisible();
  const approved = await json<RecordVO>(
    await request.post(`/api/v1/records/${record.id}/change-requests`, {
      data: {
        operation: "update",
        autoMerge: true,
        baseCommitId: record.headCommitId,
        fields: { status: "chc_approved" },
        message: "Another reviewer approves while the picker is open",
      },
    }),
  );
  const save = () => page.waitForResponse("**/api/rpc/records/changeRequest");
  const conflict = save();
  await revise.click();
  expect((await conflict).status()).toBe(409);
  await expect(status).toHaveText("Approved");
  await status.click();
  const retry = save();
  await revise.click();
  const response = await retry;
  expect(response.request().postDataJSON().json.baseCommitId).toBe(approved.headCommitId);
  expect(response.ok()).toBe(true);
  await page.reload();
  await expect(status).toHaveText("Revise");
});
