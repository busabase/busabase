import {
  type BaseVO,
  type ChangeRequestVO,
  getVisibleViewFieldSlugs,
  type ViewVO,
} from "busabase-contract/types";
import {
  dragSortableTo,
  expect,
  json,
  mergeOne,
  pickViewOption,
  reviewOne,
  test,
} from "./_fixtures";

test("staged view controls recover a hidden conditioned field with one update CR", async ({
  page,
  request,
}) => {
  const bases = await json<BaseVO[]>(await request.get("/api/v1/bases"));
  const blog = bases.find((base) => base.slug === "blog");
  if (!blog || blog.fields.length < 3) {
    throw new Error("The seeded blog base with at least three fields is required");
  }
  const visibleFields = blog.fields.slice(0, 2);
  const hiddenField = blog.fields[2];
  const viewSlug = `view-controls-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const createRequest = await json<ChangeRequestVO>(
    await request.post("/api/v1/views/change-requests", {
      data: {
        operation: "create",
        baseId: blog.id,
        config: {
          autoShowNewFields: false,
          cardSize: "large",
          fieldWidths: { [visibleFields[0].slug]: 220 },
          filters: [
            {
              fieldId: hiddenField.id,
              fieldSlug: hiddenField.slug,
              operator: "is_empty",
            },
          ],
          sorts: [
            {
              direction: "asc",
              fieldId: hiddenField.id,
              fieldSlug: hiddenField.slug,
            },
            {
              direction: "desc",
              fieldId: visibleFields[0].id,
              fieldSlug: visibleFields[0].slug,
            },
          ],
          visibleFieldSlugs: visibleFields.map((field) => field.slug),
        },
        name: "View control recovery",
        slug: viewSlug,
        submittedBy: "playwright",
        // Pin the review-first branch: this spec asserts the propose -> approve -> merge
        // workflow, which the endpoint would otherwise skip for a write-capable actor.
        autoMerge: false,
      },
    }),
  );
  await reviewOne(request, createRequest.id, "approved");
  const merged = await mergeOne(request, createRequest.id);
  if (!merged.view) {
    throw new Error("Expected the staged-control view to be merged");
  }

  await page.goto("/dashboard/local/base/blog");
  // There is no unsaved "All" grid any more: the bare route opens the Base's
  // leftmost saved view, whose toolbar is editable like any other view's.
  await expect(page).toHaveURL(/\/dashboard\/local\/base\/blog\/all-records$/);
  await expect(page.getByTestId("view-control-fields")).toBeVisible();
  await expect(page.getByTestId("view-control-toolbar-readonly")).toHaveCount(0);
  await expect(page.getByTestId("base-new-view-button")).toBeVisible();

  const workflowRequests = { merge: 0, review: 0, update: 0 };
  page.on("request", (browserRequest) => {
    if (browserRequest.method() !== "POST") {
      return;
    }
    // Match the procedure exactly: a prefix match also counts the inbox badge's
    // `changeRequests/reviewCount` refetch as a review.
    const procedure = new URL(browserRequest.url()).pathname.replace(/\/__batch__$/, "");
    if (procedure === "/api/rpc/views/changeRequest") {
      workflowRequests.update += 1;
    } else if (procedure === "/api/rpc/changeRequests/review") {
      workflowRequests.review += 1;
    } else if (procedure === "/api/rpc/changeRequests/merge") {
      workflowRequests.merge += 1;
    }
  });

  await page.goto(`/dashboard/local/base/blog/${merged.view.slug}`);
  await expect(page.locator(`[data-field-slug="${hiddenField.slug}"]`)).toHaveCount(0);
  await expect(page.getByTestId("view-control-fields")).toContainText("2/");
  await expect(page.getByTestId("view-control-filters")).toContainText("1");
  await expect(page.getByTestId("view-control-sorts")).toContainText("2");

  const activeViewTab = page.getByTestId("base-view-tabs").locator('[aria-current="page"]');
  await expect(activeViewTab).toHaveCount(1);
  const readControlSurface = (testId: string) =>
    page.getByTestId(testId).evaluate((element) => {
      const style = window.getComputedStyle(element);
      return {
        backgroundColor: style.backgroundColor,
        borderColor: style.borderTopColor,
      };
    });
  const activeViewSurface = await activeViewTab.evaluate((element) => {
    const style = window.getComputedStyle(element);
    return {
      backgroundColor: style.backgroundColor,
      borderColor: style.borderTopColor,
    };
  });
  expect(await readControlSurface("view-control-fields")).toEqual(activeViewSurface);
  expect(await readControlSurface("view-control-filters")).toEqual(activeViewSurface);
  expect(await readControlSurface("view-control-sorts")).toEqual(activeViewSurface);

  await page.getByTestId("view-control-filters").click();
  const panel = page.getByTestId("shared-view-config-editor");
  await expect(panel).toHaveAttribute("data-editor-source", "toolbar");
  const filterRow = panel.locator(`[data-condition-field-slug="${hiddenField.slug}"]`);
  await expect(filterRow).toContainText("Hidden");
  await pickViewOption(panel.getByLabel("Filter 1 operator"), "not_empty");
  await panel.getByRole("button", { name: "Add filter", exact: true }).click();
  await pickViewOption(panel.getByLabel("Filter 2 field"), visibleFields[0].id);
  await panel.getByLabel("Filter 2 value").fill("E2E shared editor");

  await panel.getByRole("button", { name: /Sort/ }).click();
  const sortRow = panel.locator(`[data-condition-field-slug="${hiddenField.slug}"]`);
  await expect(sortRow).toContainText("Hidden");
  await pickViewOption(panel.getByLabel("Sort 2 direction"), "asc");
  await panel.getByRole("button", { name: "Add sort" }).click();
  await panel.getByLabel("Move sort 3 up").click();

  await panel.getByRole("button", { name: /Fields/ }).click();
  const fieldsEditor = panel.getByTestId("toolbar-shared-fields");
  const hiddenFieldRow = fieldsEditor.locator(`[data-view-field-slug="${hiddenField.slug}"]`);
  await expect(hiddenFieldRow).toContainText("Hidden");
  await hiddenFieldRow.getByRole("checkbox").check();
  await dragSortableTo(
    page,
    hiddenFieldRow.getByRole("button", { name: `Drag to reorder ${hiddenField.name}` }),
    fieldsEditor.locator(`[data-view-field-slug="${visibleFields[1].slug}"]`),
  );
  const resetWidths = panel.getByRole("button", { exact: true, name: "Reset widths" });
  await expect(resetWidths).toBeEnabled();
  await resetWidths.click();
  await expect(resetWidths).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("view-editor-discard")).toHaveAttribute(
    "aria-label",
    "Discard staged changes",
  );

  // "Update View Now" is the primary immediate action, always visible — no
  // need to open the dropdown first (Radix's dropdown is modal while open and
  // blocks clicks on anything outside it, including this button).
  await panel.getByRole("button", { name: "Update View Now" }).click();

  await expect(page.locator(`[data-field-slug="${hiddenField.slug}"]`)).toBeVisible();
  // One call, not three: the write carries its own merge intent, so a separate
  // review and merge round trip must NOT happen (see the single-call dashboard writes).
  await expect.poll(() => ({ ...workflowRequests })).toEqual({ merge: 0, review: 0, update: 1 });
  await expect
    .poll(async () => {
      const views = await json<ViewVO[]>(await request.get(`/api/v1/bases/${blog.id}/views`));
      const view = views.find((item) => item.id === merged.view?.id);
      return {
        cardSize: view?.config.cardSize,
        fieldWidths: view?.config.fieldWidths,
        filters: view?.config.filters,
        sorts: view?.config.sorts,
        visible: view ? getVisibleViewFieldSlugs(view.config, blog.fields) : undefined,
      };
    })
    .toEqual({
      cardSize: "large",
      fieldWidths: undefined,
      filters: [
        {
          fieldId: hiddenField.id,
          fieldSlug: hiddenField.slug,
          operator: "not_empty",
        },
        {
          fieldId: visibleFields[0].id,
          fieldSlug: visibleFields[0].slug,
          operator: "contains",
          value: "E2E shared editor",
        },
      ],
      sorts: [
        {
          direction: "asc",
          fieldId: hiddenField.id,
          fieldSlug: hiddenField.slug,
        },
        {
          direction: "asc",
          fieldId: visibleFields[1].id,
          fieldSlug: visibleFields[1].slug,
        },
        {
          direction: "asc",
          fieldId: visibleFields[0].id,
          fieldSlug: visibleFields[0].slug,
        },
      ],
      visible: [visibleFields[0].slug, hiddenField.slug, visibleFields[1].slug],
    });
});

test("edit view reuses the shared fields editor and preserves unrelated config", async ({
  page,
  request,
}) => {
  const bases = await json<BaseVO[]>(await request.get("/api/v1/bases"));
  const blog = bases.find((base) => base.slug === "blog");
  if (!blog || blog.fields.length < 3) {
    throw new Error("The seeded blog base with at least three fields is required");
  }
  const visibleFields = blog.fields.slice(0, 2);
  const hiddenField = blog.fields[2];
  const viewSlug = `edit-view-fields-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const createRequest = await json<ChangeRequestVO>(
    await request.post("/api/v1/views/change-requests", {
      data: {
        operation: "create",
        baseId: blog.id,
        config: {
          autoShowNewFields: false,
          cardSize: "large",
          fieldWidths: { [visibleFields[0].slug]: 240 },
          filters: [
            {
              fieldId: visibleFields[0].id,
              fieldSlug: visibleFields[0].slug,
              operator: "not_empty",
            },
          ],
          sorts: [],
          visibleFieldSlugs: visibleFields.map((field) => field.slug),
        },
        name: "Edit view shared fields",
        slug: viewSlug,
        submittedBy: "playwright",
        // Pin the review-first branch: this spec asserts the propose -> approve -> merge
        // workflow, which the endpoint would otherwise skip for a write-capable actor.
        autoMerge: false,
      },
    }),
  );
  await reviewOne(request, createRequest.id, "approved");
  const merged = await mergeOne(request, createRequest.id);
  if (!merged.view) {
    throw new Error("Expected the edit-view saved view to be merged");
  }

  await page.goto(`/dashboard/local/base/blog/${merged.view.slug}`);
  await page.getByTestId("active-view-actions").click();
  await page.getByRole("button", { name: "Edit view" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Edit View" })).toBeVisible();
  const fieldsEditor = dialog.getByTestId("edit-view-shared-fields");
  await expect(fieldsEditor).toBeVisible();
  await expect(fieldsEditor.locator("[data-field-type-icon]").first()).toBeVisible();

  const hiddenFieldRow = fieldsEditor.locator(`[data-view-field-slug="${hiddenField.slug}"]`);
  await hiddenFieldRow.getByRole("checkbox").check();
  await dragSortableTo(
    page,
    hiddenFieldRow.getByRole("button", { name: `Drag to reorder ${hiddenField.name}` }),
    fieldsEditor.locator(`[data-view-field-slug="${visibleFields[1].slug}"]`),
  );
  const resetWidths = fieldsEditor.getByRole("button", { exact: true, name: "Reset widths" });
  await expect(resetWidths).toBeEnabled();
  await resetWidths.click();
  await expect(resetWidths).toBeDisabled();

  const workflowRequests = { merge: 0, review: 0, update: 0 };
  page.on("request", (browserRequest) => {
    if (browserRequest.method() !== "POST") {
      return;
    }
    // Match the procedure exactly: a prefix match also counts the inbox badge's
    // `changeRequests/reviewCount` refetch as a review.
    const procedure = new URL(browserRequest.url()).pathname.replace(/\/__batch__$/, "");
    if (procedure === "/api/rpc/views/changeRequest") {
      workflowRequests.update += 1;
    } else if (procedure === "/api/rpc/changeRequests/review") {
      workflowRequests.review += 1;
    } else if (procedure === "/api/rpc/changeRequests/merge") {
      workflowRequests.merge += 1;
    }
  });

  // "Update View Now" is the primary immediate action, always visible.
  await dialog.getByRole("button", { name: "Update View Now" }).click();

  await expect(dialog).toBeHidden();
  // One call, not three: the write carries its own merge intent, so a separate
  // review and merge round trip must NOT happen (see the single-call dashboard writes).
  await expect.poll(() => ({ ...workflowRequests })).toEqual({ merge: 0, review: 0, update: 1 });
  await expect
    .poll(async () => {
      const views = await json<ViewVO[]>(await request.get(`/api/v1/bases/${blog.id}/views`));
      const view = views.find((item) => item.id === merged.view?.id);
      return {
        cardSize: view?.config.cardSize,
        fieldWidths: view?.config.fieldWidths,
        filters: view?.config.filters,
        sorts: view?.config.sorts,
        visible: view ? getVisibleViewFieldSlugs(view.config, blog.fields) : undefined,
      };
    })
    .toEqual({
      cardSize: "large",
      fieldWidths: undefined,
      filters: [
        {
          fieldId: visibleFields[0].id,
          fieldSlug: visibleFields[0].slug,
          operator: "not_empty",
        },
      ],
      sorts: [],
      visible: [visibleFields[0].slug, hiddenField.slug, visibleFields[1].slug],
    });
});
