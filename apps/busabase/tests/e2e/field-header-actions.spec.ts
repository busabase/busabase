import type { BaseVO, ChangeRequestVO } from "busabase-contract/types";
import { expect, json, mergeOne, reviewOne, test } from "./_fixtures";

test("field header actions require a saved view and support keyboard quick sorting", async ({
  page,
  request,
}) => {
  const bases = await json<BaseVO[]>(await request.get("/api/v1/bases"));
  const blog = bases.find((base) => base.slug === "blog");
  if (!blog) {
    throw new Error("The seeded blog base is required for the field header actions test");
  }

  const viewSlug = `field-header-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const createViewRequest = await json<ChangeRequestVO>(
    await request.post("/api/v1/views/change-requests", {
      data: {
        operation: "create",
        baseId: blog.id,
        config: { filters: [], sorts: [] },
        name: "Field header actions",
        slug: viewSlug,
        submittedBy: "playwright",
        // Pin the review-first branch: this spec asserts the propose -> approve -> merge
        // workflow, which the endpoint would otherwise skip for a write-capable actor.
        autoMerge: false,
      },
    }),
  );
  await reviewOne(request, createViewRequest.id, "approved");
  const merged = await mergeOne(request, createViewRequest.id);
  if (!merged.view) {
    throw new Error("Expected the field header actions saved view to be merged");
  }

  // Every Base normally has at least one saved view and opens on it, so the
  // only way to reach the plain, view-less grid is a Base created without its
  // default view (`defaultView: false`). That fallback must stay read-only.
  const viewlessSlug = `viewless-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  await json<BaseVO>(
    await request.post("/api/v1/bases", {
      data: {
        autoMerge: true,
        defaultView: false,
        fields: [{ name: "Title", required: true, slug: "title", type: "text" }],
        name: "Viewless header actions",
        slug: viewlessSlug,
      },
    }),
  );
  await page.goto(`/dashboard/local/base/${viewlessSlug}`);
  await expect(page.getByTestId("view-control-toolbar-readonly")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/dashboard/local/base/${viewlessSlug}$`));

  const allViewAction = page.getByRole("button", { name: "Actions for Title" });
  await allViewAction.focus();
  await page.keyboard.press("Enter");
  const savedViewPrompt = page.getByText(/Create or open a saved view to sort, filter/);
  await expect(savedViewPrompt).toBeVisible();
  // With no saved view open, the panel offers "Edit field" (-> the Design tab)
  // rather than a "New view" action that opens a creation dialog inline —
  // creating a view is Design's job now, matching the "Edit field" link this
  // same panel already shows once a view exists (asserted below).
  await expect(
    savedViewPrompt.locator("xpath=..").getByRole("link", { name: "Edit field" }),
  ).toHaveAttribute("href", `/dashboard/local/base/${viewlessSlug}/design`);
  await page.keyboard.press("Escape");

  await page.goto(`/dashboard/local/base/blog/${merged.view.slug}`);
  const titleHeader = page.locator('[role="columnheader"][data-field-slug="title"]');
  const titleAction = titleHeader.getByRole("button", { name: "Actions for Title" });
  await titleAction.focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("header-view-sort-title").click();
  let editor = page.getByTestId("shared-view-config-editor");
  await expect(editor).toHaveAttribute("data-editor-source", "header");
  await expect(editor.getByTestId("header-contextual-view-editor")).toContainText("Title");
  const focusedSort = editor.locator('[data-focused-condition="true"]');
  await expect(focusedSort.getByLabel("Sort 1 field")).toHaveAttribute(
    "data-value",
    blog.fields[0].id,
  );
  await expect(focusedSort.getByLabel("Sort 1 field")).toBeFocused();
  await editor.getByTestId("view-editor-discard").click();

  await titleAction.click();
  await page.getByTestId("header-view-filter-title").click();
  editor = page.getByTestId("shared-view-config-editor");
  await expect(editor).toHaveAttribute("data-editor-source", "header");
  await expect(editor.getByTestId("header-contextual-view-editor")).toContainText("Title");
  const focusedFilter = editor.locator('[data-focused-condition="true"]');
  await expect(focusedFilter.getByLabel("Filter 1 field")).toHaveAttribute(
    "data-value",
    blog.fields[0].id,
  );
  await expect(focusedFilter.getByLabel("Filter 1 field")).toBeFocused();
  await editor.getByTestId("view-editor-discard").click();

  const coverHeader = page.locator('[role="columnheader"][data-field-slug="cover_image"]');
  await coverHeader.getByRole("button", { name: "Actions for Cover Image" }).click();
  // The link carries the view it was opened from, so a field added there is shown in that view.
  await expect(page.getByRole("link", { name: "Edit field" })).toHaveAttribute(
    "href",
    /^\/dashboard\/local\/base\/blog\/design\?originViewId=viw\w+$/,
  );
  await page.getByRole("button", { name: "Hide field" }).click();
  await expect(coverHeader).toHaveCount(0);
});

test("the grid ends on a real field column, with no record-status column", async ({ page }) => {
  await page.goto("/dashboard/local/base/field-type-lab");
  const grid = page.getByTestId("base-records-grid");
  const headers = grid.getByRole("columnheader");
  // Wait for real rows so the assertions below can't pass against the skeleton.
  await expect(grid.getByTestId("base-record-select").first()).toBeVisible();

  // The right-hand sticky "record status" column is gone: every live record is
  // `status: "active"`, so it was a constant pill eating 112px on every base.
  await expect(grid.getByRole("columnheader", { name: "Record status" })).toHaveCount(0);
  await expect(grid.getByRole("columnheader", { name: "Commit" })).toHaveCount(0);

  // The last column is now an ordinary field header (position:relative for its
  // resize handle), not a right-pinned sticky one.
  const lastHeader = headers.last();
  await expect(lastHeader).toHaveAttribute("data-field-slug", /.+/);
  await expect
    .poll(() => lastHeader.evaluate((element) => getComputedStyle(element).position))
    .not.toBe("sticky");
});
