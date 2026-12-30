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
