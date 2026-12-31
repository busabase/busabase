import type { BaseVO } from "busabase-contract/types";
import { expect, json, test } from "./_fixtures";

test("review matching records across pages, share, return to the last row and archive", async ({
  page,
  request,
  context,
}, info) => {
  test.setTimeout(180_000);
  const slug = `review-${Date.now()}`;
  const base = await json<BaseVO>(
    await request.post("/api/v1/bases", {
      data: {
        autoMerge: true,
        name: "Partner review",
        slug,
        fields: [
          { name: "Partner", slug: "partner", type: "text", required: true },
          { name: "Region", slug: "region", type: "text" },
          { name: "Priority", slug: "priority", type: "number" },
        ],
      },
    }),
  );
  await json(
    await request.post(`/api/v1/bases/${base.id}/records/bulk-change-request`, {
      data: {
        autoMerge: true,
        records: [
          ...Array.from({ length: 51 }, (_, i) => ({
            partner: `Studio ${51 - i}`,
            region: "Lisbon",
            priority: 51 - i,
          })),
          { partner: "Unranked", region: "Lisbon" },
          { partner: "Outside region", region: "Paris", priority: 30 },
        ],
      },
    }),
  );
  await json(
    await request.post("/api/v1/views/change-requests", {
      data: {
        operation: "create",
        autoMerge: true,
        baseId: base.id,
        type: "table",
        name: "By priority",
        slug: "by-priority",
        config: {
          filters: [{ fieldSlug: "priority", operator: "not_empty" }],
          sorts: [{ fieldSlug: "priority", direction: "asc" }],
        },
      },
    }),
  );
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(`/dashboard/local/base/${slug}/by-priority?recordPageSize=50&lang=en`);
  const find = page.getByTestId("base-record-find-input");
  await find.fill("Lisbon");
  await expect(page).toHaveURL(/recordFind=Lisbon/);
  const row = (n: number) => page.getByRole("button", { name: `Open: Studio ${n}`, exact: true });
  const dialog = page.getByTestId("record-detail-dialog");
  const previous = dialog.getByTestId("record-previous");
  const next = dialog.getByTestId("record-next");
  await row(1).click();
  await expect(previous).toBeDisabled();
  await expect(dialog.locator("header")).toContainText("1 / 51");
  const comment = dialog.getByRole("textbox", { name: "Add comment", exact: true });
  await comment.fill("Check contract");
  await comment.press("Alt+ArrowDown");
  await next.click();
  await expect(
    page.getByText("Finish or cancel your edits before switching records.").first(),
  ).toBeVisible();
  await expect(comment).toHaveValue("Check contract");
  await expect(dialog).toHaveAccessibleName("Studio 1");
  await comment.clear();

  // A failed full read must not replace the visible detail with a partial table row.
  const skeleton = dialog.getByTestId("record-navigation-skeleton");
  const originalUrl = page.url();
  const release = Promise.withResolvers<void>();
  await page.route(
    "**/api/rpc/records/get",
    async (route) => {
      await release.promise;
      await route.abort();
    },
    { times: 1 },
  );
  await next.click();
  try {
    await expect(skeleton).toBeVisible();
    await expect(skeleton).toContainText("Partner");
    await expect(skeleton).toContainText("Region");
    await expect(dialog).toHaveAccessibleName("Loading next record…");
    await expect(dialog.locator("[data-record-detail-scroll]")).toBeHidden();
    await expect(page).toHaveURL(originalUrl);
    await expect(next).toBeDisabled();
  } finally {
    release.resolve();
  }
  await expect(skeleton).toHaveCount(0);
  await expect(next).toBeEnabled();
  await expect(dialog).toHaveAccessibleName("Studio 1");
  await next.click();
  await expect(dialog).toHaveAccessibleName("Studio 2");
  await page.mouse.move(0, 0);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.locator("[data-base-detail-scroll]").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await row(31).click();
  await expect(dialog).toHaveAccessibleName("Studio 31");
  const shell = await dialog.elementHandle();
  if (!shell) throw new Error("Record preview did not open");
  for (let i = 32; i <= 51; i++) {
    await next.click();
    await expect(dialog).toHaveAccessibleName(`Studio ${i}`);
  }
  expect(await shell.evaluate((element) => element.isConnected)).toBe(true);
  await expect(next).toBeDisabled();
  await expect(page).toHaveURL(/recordPage=2/);
  await page.keyboard.press("Alt+ArrowUp");
  await expect(dialog).toHaveAccessibleName("Studio 50");
  await expect(page).toHaveURL(/recordPage=1/);
  await page.keyboard.press("Alt+ArrowDown");
  await expect(dialog).toHaveAccessibleName("Studio 51");
  const recordId = new URL(page.url()).searchParams.get("record");
  await dialog.screenshot({ path: info.outputPath("last-partner.png") });
  const share = dialog.getByTestId("record-share");
  await share.click();
  const shareDialog = page.getByTestId("record-share-dialog");
  await shareDialog.getByRole("button", { name: "Copy link", exact: true }).click();
  await expect
    .poll(async () => page.evaluate(() => navigator.clipboard.readText()))
    .toContain(`/base/${base.nodeId}/${recordId}?layout=default`);
  await page.keyboard.press("Escape");
  await expect(share).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(row(51)).toBeFocused();
  await row(51).click();
  await expect(dialog).toHaveAccessibleName("Studio 51");
  await dialog.getByTestId("record-more").click();
  await page.getByTestId("record-delete").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Record deleted", { exact: true }).first()).toBeVisible();
  await expect(page).not.toHaveURL(/record=/);
  await page.reload();
  await expect(row(1)).toBeAttached();
  await expect(row(51)).toHaveCount(0);
  await expect(find).toHaveValue("Lisbon");
  await find.fill("Studio 29");
  await expect(page).toHaveURL(/recordFind=Studio(\+|%20)29/);
  await expect(page.locator("[data-expand-record]")).toHaveCount(1);
  await row(29).click();
  await expect(dialog).toHaveAccessibleName("Studio 29");
  await expect(next).toHaveCount(0);
  await expect(previous).toHaveCount(0);
});

test.describe("record dialog on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });

  test("keeps navigation icon-only and moves sharing and full page into More", async ({
    page,
    request,
  }) => {
    const slug = `phone-review-${Date.now()}`;
    const base = await json<BaseVO>(
      await request.post("/api/v1/bases", {
        data: {
          autoMerge: true,
          name: "Partner review",
          slug,
          fields: [{ name: "Partner", slug: "partner", type: "text", required: true }],
        },
      }),
    );
    await json(
      await request.post(`/api/v1/bases/${base.id}/records/bulk-change-request`, {
        data: {
          autoMerge: true,
          records: [{ partner: "Harbor Studio" }, { partner: "Maple Atelier" }],
        },
      }),
    );
    await page.goto(`/dashboard/local/base/${slug}?lang=en`);
    await page.locator("[data-expand-record]").first().tap();
    const dialog = page.getByTestId("record-detail-dialog");
    const header = dialog.locator("header").first();
    const title = header.getByRole("heading");
    const more = header.getByTestId("record-more");
    const next = header.getByTestId("record-next");
    await expect(next).toBeEnabled();
    const hero = dialog.getByRole("heading", { level: 1 });
    await expect(hero).toBeVisible();
    await expect(dialog).toHaveAccessibleName(await hero.innerText());
    // A screen-reader-only title still has a 1px box and is visible to Playwright.
    await expect(title).toHaveCSS("width", "1px");
    const controls = header.locator("button:visible, a:visible");
    await expect(controls).toHaveCount(4);
    expect(
      await controls.evaluateAll((items) => items.map((item) => item.getAttribute("aria-label"))),
    ).toEqual(["Previous record", "Next record", "More actions", "Close"]);
    for (const button of await controls.all()) {
      await expect(button).toHaveCSS("width", "44px");
      await expect(button).toHaveCSS("height", "44px");
    }

    const release = Promise.withResolvers<void>();
    await page.route(
      "**/api/rpc/records/get",
      async (route) => {
        await release.promise;
        await route.continue();
      },
      { times: 1 },
    );
    await next.tap();
    try {
      await expect(dialog.getByTestId("record-navigation-skeleton")).toBeVisible();
      await expect(next.locator("svg")).toHaveCSS("animation-name", "spin");
      await expect(dialog).toHaveAccessibleName("Loading next record…");
      await expect(title).toHaveCSS("width", "1px");
    } finally {
      release.resolve();
    }
    await expect(hero).toBeVisible();
    await expect(dialog).toHaveAccessibleName(await hero.innerText());
    const recordId = new URL(page.url()).searchParams.get("record");
    await more.tap();
    const items = page.getByRole("menu").getByRole("menuitem");
    await expect(items.nth(0)).toHaveAccessibleName("Share");
    await expect(items.nth(1)).toHaveAccessibleName("Open full page");
    await items.first().tap();
    const share = page.getByTestId("record-share-dialog");
    await expect(share.getByRole("textbox")).toHaveValue(
      new RegExp(`/${recordId}\\?layout=default`),
    );
    await share.getByRole("button", { name: "Close", exact: true }).tap();
    await expect(more).toBeFocused();
    await more.tap();
    await items.nth(1).tap();
    await expect(page).toHaveURL(new RegExp(`/base/${slug}/${recordId}\\?`));
    await expect(dialog).toHaveCount(0);
  });
});

test("edit in the dialog, expand repeatedly and return to the original view", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const slug = `details-${Date.now()}`;
  const base = await json<BaseVO>(
    await request.post("/api/v1/bases", {
      data: {
        autoMerge: true,
        slug,
        name: "Supplier reviews",
        fields: [{ name: "Company", slug: "company", type: "text", required: true }],
      },
    }),
  );
  await json(
    await request.post(`/api/v1/bases/${base.id}/records/bulk-change-request`, {
      data: {
        autoMerge: true,
        records: [{ company: "Ferry Studio" }, { company: "Magnolia Studio" }],
      },
    }),
  );
  await page.goto(`/dashboard/local/base/${slug}?lang=en&recordPageSize=25`);
  const rows = page.locator("[data-expand-record]");
  await rows.first().waitFor();
  await page.getByTestId("base-record-find-input").fill("Studio");
  await expect(page).toHaveURL(/recordFind=Studio/);
  const original = page.url();
  await rows.first().click();
  const dialog = page.getByTestId("record-detail-dialog");
  const edit = page.getByTestId("record-edit");
  const heading = page.getByTestId("record-page-heading");
  const title = heading.locator('[aria-current="page"]');
  const company = page.getByLabel("Company", { exact: true });
  const save = page.getByRole("button", { name: "Save changes", exact: true });
  const expand = dialog.getByRole("link", { name: "Open full page" });
  await edit.waitFor();
  const preview = page.url();
  await edit.click();
  await expect(page).toHaveURL(preview);
  await expect(dialog.getByTestId("record-next")).toHaveCount(0);
  await company.fill("Oriole Studio");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(company).toHaveValue("Oriole Studio");
  await save.click();
  await expect(dialog).toHaveAccessibleName("Oriole Studio");
  await expect(page).toHaveURL(preview);
  await dialog.getByTestId("record-next").click();
  await expect(dialog).not.toHaveAccessibleName("Oriole Studio");
  await expect(dialog.getByTestId("record-previous")).toBeEnabled();
  const last = page.url();
  const id = new URL(last).searchParams.get("record");
  const dialogTitle = await dialog.getByRole("heading", { level: 1 }).innerText();
  await expand.click();
  await title.waitFor();
  const length = await page.evaluate(() => history.length);
  for (let cycle = 0; cycle < 10; cycle++) {
    await page.getByTestId("record-minimize").click();
    await expect(page).toHaveURL(last);
    await expand.click();
    await title.waitFor();
    expect(await page.evaluate(() => history.length)).toBe(length);
  }
  const full = page.url();
  const baseLink = heading.getByRole("link", { name: "Supplier reviews", exact: true });
  await expect(baseLink).toBeVisible();
  await expect(title).toHaveText(dialogTitle);
  await baseLink.click();
  await expect(page).toHaveURL(original);
  await expect(page.locator(`[data-expand-record="${id}"]`)).toBeFocused();
  expect(await page.evaluate(() => history.length)).toBe(length);
  await page.locator(`[data-expand-record="${id}"]`).click();
  await expand.click();
  await expect(page).toHaveURL(full);
  await edit.click();
  await expect(page).toHaveURL(/\/edit\?/);
  await company.fill("Unsubmitted");
  await page.getByTestId("record-back").click();
  await page.getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(page).toHaveURL(full);
  await expect(title).not.toHaveText("Unsubmitted");
  await page.getByTestId("record-close").click();
  await expect(page).toHaveURL(original);
  await expect(page.locator(`[data-expand-record="${id}"]`)).toBeFocused();
  await rows.first().click();
  await expand.click();
  await page.getByTestId("record-back").click();
  await expect(page).toHaveURL(original);
  await expect(dialog).toHaveCount(0);

  // An action on the host toaster must stay clickable through the modal's focus trap.
  await rows.first().click();
  await edit.click();
  await company.fill("Pending Studio");
  await page.getByRole("button", { name: "More submit options" }).click();
  await page.getByRole("menuitem", { name: "Submit change request", exact: true }).click();
  await expect(dialog.getByTestId("record-edit")).toBeVisible();
  await expect(dialog).not.toHaveAccessibleName("Pending Studio");
  await page.getByText("View request", { exact: true }).click();
  await expect(page).toHaveURL(/\/inbox\/crq/);
});

for (const presentation of ["dialog", "page"]) {
  for (const decision of ["Keep editing", "Discard changes"]) {
    test(`View request protects a newer ${presentation} draft: ${decision}`, async ({
      page,
      request,
    }) => {
      const base = await json<BaseVO>(
        await request.post("/api/v1/bases", {
          data: {
            autoMerge: true,
            slug: `proposal-${presentation}-${Date.now()}`,
            name: "Supplier proposals",
            fields: [{ name: "Company", slug: "company", type: "text", required: true }],
          },
        }),
      );
      await json(
        await request.post(`/api/v1/bases/${base.id}/change-requests`, {
          data: { autoMerge: true, fields: { company: "Harbor Studio" } },
        }),
      );
      await page.goto(`/dashboard/local/base/${base.slug}?lang=en`);
      await page.getByRole("button", { name: "Open: Harbor Studio", exact: true }).click();
      if (presentation === "page") {
        await page.getByRole("link", { name: "Open full page" }).click();
        await expect(page.getByTestId("record-page-heading")).toBeVisible();
      }
      const edit = page.getByTestId("record-edit");
      const company = page.getByLabel("Company", { exact: true });
      await edit.click();
      await company.fill("First proposal");
      await page.getByRole("button", { name: "More submit options" }).click();
      const submitted = page.waitForResponse("**/api/rpc/records/changeRequest");
      await page.getByRole("menuitem", { name: "Submit change request" }).click();
      const response = await submitted;
      expect(response.ok()).toBe(true);
      const { json: proposal }: { json: { id: string } } = await response.json();

      // The toast belongs to the first submission, but the guard belongs to the new editor.
      await edit.click();
      await company.fill("New draft");
      const editingUrl = page.url();
      await page.getByText("View request", { exact: true }).click();
      await expect(page.getByText("Discard unsaved changes?", { exact: true })).toBeVisible();
      await expect(page).toHaveURL(editingUrl);
      await page.getByRole("button", { name: decision, exact: true }).click();
      if (decision === "Keep editing") {
        await expect(company).toHaveValue("New draft");
        await expect(company).toBeFocused();
        await expect(page).toHaveURL(editingUrl);
      } else {
        await expect(page).toHaveURL(
          (url) => url.pathname === `/dashboard/local/inbox/${proposal.id}`,
        );
      }
    });
  }
}
