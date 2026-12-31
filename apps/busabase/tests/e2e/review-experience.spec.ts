import {
  type APIRequestContext,
  cmsPostFields,
  expect,
  json,
  mergeOne,
  reviewOne,
  test,
  unique,
} from "./_fixtures";

interface BaseVO {
  id: string;
  slug: string;
}

interface ChangeRequestVO {
  id: string;
  status: string;
  primaryOperation?: { id: string } | null;
  record?: RecordVO | null;
}

interface RecordVO {
  id: string;
  base: { slug: string };
  headCommit: { payload: Record<string, unknown> };
}

const getBlogBase = async (request: APIRequestContext) => {
  const bases = await json<BaseVO[]>(await request.get("/api/v1/bases"));
  const blogBase = bases.find((base) => base.slug === "blog");
  if (!blogBase) {
    throw new Error("Blog base not found");
  }
  return blogBase;
};

test("review -> merge -> refresh keeps user-visible lineage", async ({ page, request }) => {
  const blogBase = await getBlogBase(request);
  const title = unique("E2E lineage record");

  const created = await json<ChangeRequestVO>(
    await request.post(`/api/v1/bases/${blogBase.id}/change-requests`, {
      data: {
        fields: cmsPostFields({
          title,
          body: "Lineage should remain visible after merge and refresh.",
        }),
        message: "Create lineage test record",
        submittedBy: "e2e-agent",
        autoMerge: false,
      },
    }),
  );

  await page.goto(`/dashboard/local/inbox/${created.id}`);
  await expect(page.getByText("Waiting for your review")).toBeVisible();
  await page.getByRole("radio", { name: "Approve" }).check();
  await page.getByRole("button", { exact: true, name: "Approve" }).click();
  await expect(
    page.getByRole("complementary").getByText("Approved · ready to merge"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Merge into Base" }).click();
  await expect(page).toHaveURL(/\/dashboard\/local\/base\/blog\/rec/);
  await expect(page.getByText("Lineage", { exact: true })).toBeVisible();
  await expect(page.getByText("Review history")).toBeVisible();
  await expect(page.getByLabel("Technical IDs")).not.toHaveAttribute("open", "");
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await page.getByRole("complementary").getByRole("link", { exact: true, name: "View" }).click();
  await expect(page).toHaveURL(new RegExp(`/dashboard/local/inbox/${created.id}$`));
  await page.goBack();

  await page.reload();
  await expect(page.getByText("Lineage", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
});

test("request changes is recoverable and revision returns to review", async ({ page, request }) => {
  const blogBase = await getBlogBase(request);
  const title = unique("E2E request changes");
  const fields = cmsPostFields({ title, body: "Initial body from an agent." });
  const created = await json<ChangeRequestVO>(
    await request.post(`/api/v1/bases/${blogBase.id}/change-requests`, {
      data: {
        fields,
        message: "Create request-changes test record",
        submittedBy: "e2e-agent",
        autoMerge: false,
      },
    }),
  );
  const operationId = created.primaryOperation?.id;
  if (!operationId) {
    throw new Error("Created CR has no operation");
  }

  await page.goto(`/dashboard/local/inbox/${created.id}`);
  await page.getByRole("radio", { name: "Request changes" }).check();
  await page.getByLabel("Review summary").fill("Tighten the claim and mention @ai.");
  await page.getByRole("button", { exact: true, name: "Request changes" }).click();
  await expect(page.getByText("Changes requested · awaiting revision")).toBeVisible();
  await expect(page.getByText("Changes were requested.")).toBeVisible();

  await json<ChangeRequestVO>(
    await request.post(`/api/v1/operations/${operationId}/revisions`, {
      data: {
        fields: {
          ...fields,
          body: "Revised body with a tighter claim and clear source discipline.",
        },
        message: "Agent revision",
        author: "e2e-agent",
      },
    }),
  );

  await page.reload();
  await expect(page.getByText("Waiting for your review")).toBeVisible();
  await expect(page.getByText("changed since review")).toBeVisible();
  await expect(page.getByRole("radio", { name: "Approve" })).toBeChecked();
});

test("same-field merge conflict stays visible and recoverable", async ({ page, request }) => {
  const blogBase = await getBlogBase(request);
  const title = unique("E2E conflict base");
  const fields = cmsPostFields({ title, body: "original body" });

  const createCr = await json<ChangeRequestVO>(
    await request.post(`/api/v1/bases/${blogBase.id}/change-requests`, {
      data: {
        fields,
        message: "Create conflict base record",
        submittedBy: "e2e-agent",
        autoMerge: false,
      },
    }),
  );
  await reviewOne(request, createCr.id, "approved");
  const merged = await mergeOne(request, createCr.id);
  if (!merged.record) throw new Error("Expected create merge to return a record");
  const recordId = merged.record.id;

  const firstUpdate = await json<ChangeRequestVO>(
    await request.post(`/api/v1/records/${recordId}/change-requests`, {
      data: {
        operation: "update",
        fields: { ...fields, title: `${title} A` },
        message: "First title edit",
        author: "e2e-editor-a",
        autoMerge: false,
      },
    }),
  );
  const conflictingUpdate = await json<ChangeRequestVO>(
    await request.post(`/api/v1/records/${recordId}/change-requests`, {
      data: {
        operation: "update",
        fields: { ...fields, title: `${title} B` },
        message: "Second title edit",
        author: "e2e-editor-b",
        autoMerge: false,
      },
    }),
  );

  await reviewOne(request, firstUpdate.id, "approved");
  await mergeOne(request, firstUpdate.id);

  await page.goto(`/dashboard/local/inbox/${conflictingUpdate.id}`);
  const reviewPanel = page.getByRole("complementary");
  await reviewPanel.getByRole("radio", { name: "Approve" }).check();
  await reviewPanel.getByRole("button", { exact: true, name: "Approve" }).click();
  await expect(reviewPanel.getByText("Approved · ready to merge")).toBeVisible();
  await reviewPanel.getByRole("button", { name: "Merge into Base" }).click();
  await expect(page.getByText("Merge needs review")).toBeVisible();
  // The conflict is surfaced twice by design: the raw backend message (in the
  // ReviewConflictPanel banner) embeds "Conflicting field(s): title", and the
  // ConflictDiffPanel below it restates the same fields as a styled pill list —
  // match either, .first() avoids a strict-mode multi-match failure.
  await expect(page.getByText(/Conflicting field.*title/).first()).toBeVisible();
  await expect(page.getByText("The change request is still safe here")).toBeVisible();
  await expect(page.getByRole("heading", { name: `${title} B` })).toBeVisible();
});

test("a pending deletion follows the record and can be resubmitted after rejection", async ({
  page,
  request,
}) => {
  const base = await json<BaseVO>(
    await request.post("/api/v1/bases", {
      data: {
        autoMerge: true,
        name: "Delete review",
        slug: `review-delete-${Date.now()}`,
        fields: [{ name: "Title", slug: "title", type: "text", required: true }],
      },
    }),
  );
  const title = unique("Reviewable deletion");
  const record = await json<RecordVO>(
    await request.post(`/api/v1/bases/${base.id}/change-requests`, {
      data: { autoMerge: true, fields: { title } },
    }),
  );

  // Local dashboard sessions have write access. Forward their actual delete
  // through the same server's permission-scoped API to exercise the proposal path.
  const proposals: string[] = [];
  await page.route("**/api/rpc/records/changeRequest", async (route) => {
    const { recordId, ...operation } = route.request().postDataJSON().json;
    expect(recordId).toBe(record.id);
    expect(operation).toEqual({ operation: "delete", deleteMode: "archive" });
    const result = await json<ChangeRequestVO & { materialized: boolean }>(
      await request.post(`/api/v1/records/${recordId}/change-requests`, {
        headers: { "x-busabase-relay-permission-level": "changeRequest" },
        data: operation,
      }),
    );
    expect(result.materialized).toBe(false);
    expect(result.status).toBe("in_review");
    proposals.push(result.id);
    await route.fulfill({ json: { json: result } });
  });

  const path = `/dashboard/local/base/${base.slug}/${record.id}`;
  await page.goto(path);
  await page.getByTestId("record-more").click();
  const remove = page.getByRole("menuitem", { name: "Delete record" });
  await remove.click();
  await expect(page.getByText("Record deletion submitted for review").first()).toBeVisible();
  await expect(page).toHaveURL(path);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await page.getByTestId("record-minimize").click();
  const dialog = page.getByTestId("record-detail-dialog");
  await dialog.getByTestId("record-more").click();
  await expect(remove).toBeDisabled();
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(proposals).toHaveLength(1);

  // Close is a terminal rejection. A reviewer requesting revisions instead
  // would leave a live, editable proposal.
  const closed = await json<ChangeRequestVO>(
    await request.post(`/api/v1/change-requests/${proposals[0]}/close`, { data: {} }),
  );
  expect(closed.status).toBe("rejected");
  await page.locator(`[data-record-id="${record.id}"] [data-expand-record]`).click();
  await dialog.getByTestId("record-more").click();
  await expect(remove).toBeEnabled();
  await remove.click();
  await expect.poll(() => proposals.length).toBe(2);
  expect(proposals[1]).not.toBe(proposals[0]);
  await expect(dialog.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  const current = await json<RecordVO>(
    await request.get(`/api/v1/records/get?recordId=${record.id}`),
  );
  expect(current.headCommit.payload.title).toBe(title);
  await json(await request.post(`/api/v1/change-requests/${proposals[1]}/close`, { data: {} }));
});
