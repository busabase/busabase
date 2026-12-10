import type { APIRequestContext, Locator, Page, TestInfo } from "@playwright/test";
import type { BaseVO, ChangeRequestVO, RecordVO, ViewVO } from "busabase-contract/types";
import { expect, json, mergeOne, reviewOne, test } from "./_fixtures";
import { splitBatches } from "./helpers/split-batches";

// Real HTTP, database and the shipped dashboard: column summaries and a grouped
// table, driven the way a reviewer would. Run with `playwright.group-summary.config.ts`.
test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);
test.use({ viewport: { width: 1512, height: 982 } });

const LEAD_ROWS = 56;
type Fixture = { base: BaseVO; view: ViewVO; wonId: string };
let fixture: Fixture;

async function createFixture(request: APIRequestContext): Promise<Fixture> {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const base = await json<BaseVO>(
    await request.post("/api/v1/bases", {
      data: {
        autoMerge: true,
        name: `Pipeline ${suffix}`,
        slug: `pipeline-${suffix}`,
        fields: [
          { slug: "title", name: "Deal", type: "text", required: true },
          {
            slug: "stage",
            name: "Stage",
            type: "select",
            options: {
              choices: [
                { id: "c_lead", name: "Lead", color: "cyan" },
                { id: "c_won", name: "Won", color: "emerald" },
                { id: "c_lost", name: "Lost", color: "rose" },
              ],
            },
          },
          { slug: "amount", name: "Amount", type: "number" },
          { slug: "notes", name: "Notes", type: "text" },
          { slug: "hot", name: "Hot", type: "checkbox" },
        ],
      },
    }),
  );
  const records = [
    ...Array.from({ length: LEAD_ROWS }, (_, index) => ({
      title: `Lead ${String(index + 1).padStart(2, "0")}`,
      stage: "c_lead",
      amount: 10,
      ...(index % 2 === 0 ? { notes: "call back" } : {}),
      ...(index % 4 === 0 ? { hot: true } : {}),
    })),
    { title: "Won deal", stage: "c_won", amount: 500, notes: "signed", hot: true },
    { title: "Unsorted deal", amount: 40 },
  ];
  const bulk = await json<ChangeRequestVO>(
    await request.post(`/api/v1/bases/${base.id}/records/bulk-change-request`, {
      data: { records, message: "Seed pipeline" },
    }),
  );
  await reviewOne(request, bulk.id, "approved");
  await mergeOne(request, bulk.id);
  const view = await json<ViewVO>(
    await request.post("/api/v1/views/change-requests", {
      data: {
        operation: "create",
        baseId: base.id,
        autoMerge: true,
        name: "Board grid",
        slug: "board-grid",
      },
    }),
  );
  const page = await json<{ records: RecordVO[] }>(
    await request.get(`/api/v1/records/page?baseId=${base.id}&pageSize=100`),
  );
  const won = page.records.find((record) => record.headCommit.payload.title === "Won deal");
  if (!won) throw new Error("Seeded Won deal is missing");
  return { base, view, wonId: won.id };
}

const shot = (page: Page, info: TestInfo, name: string) =>
  page.screenshot({ path: info.outputPath(`${name}.png`), animations: "disabled" });

const footerCell = (page: Page, slug: string): Locator =>
  page.getByTestId("grid-summary-footer").locator(`[data-summary-field="${slug}"]`);

const groupHeader = (page: Page, id: string): Locator =>
  page.locator(`[data-testid="grid-group-header"][data-group-id="${id}"]`);

/**
 * A base grouped by a select with `groups` choices and `rowsPerGroup` rows in
 * each, bulk-seeded in one change request per batch. Row titles are
 * `Group <g> row <r>`, so any row can be located by text.
 */
async function createGroupsFixture(
  request: APIRequestContext,
  { groups, rowsPerGroup, label }: { groups: number; rowsPerGroup: number; label: string },
) {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const choices = Array.from({ length: groups }, (_, i) => ({
    id: `c_${i}`,
    name: `Group ${i}`,
    color: "cyan",
  }));
  const base = await json<BaseVO>(
    await request.post("/api/v1/bases", {
      data: {
        autoMerge: true,
        name: `${label} ${suffix}`,
        slug: `${label.toLowerCase().replace(/\s+/g, "-")}-${suffix}`,
        fields: [
          { slug: "title", name: "Title", type: "text" },
          { slug: "stage", name: "Stage", type: "select", options: { choices } },
        ],
      },
    }),
  );
  const records = choices.flatMap((choice, group) =>
    Array.from({ length: rowsPerGroup }, (_, row) => ({
      title: `Group ${group} row ${row}`,
      stage: choice.id,
    })),
  );
  for (let start = 0; start < records.length; start += 800) {
    const bulk = await json<ChangeRequestVO>(
      await request.post(`/api/v1/bases/${base.id}/records/bulk-change-request`, {
        data: { records: records.slice(start, start + 800), message: `Seed ${label}` },
      }),
    );
    await reviewOne(request, bulk.id, "approved");
    await mergeOne(request, bulk.id);
  }
  const view = await json<ViewVO>(
    await request.post("/api/v1/views/change-requests", {
      data: {
        operation: "create",
        baseId: base.id,
        autoMerge: true,
        name: "Grouped",
        slug: "grouped",
        config: { groupBy: [{ fieldSlug: "stage", direction: "asc" }] },
      },
    }),
  );
  return { base, view, groups };
}

type ListPageInput = { json?: { page?: number; filters?: { value?: string }[] } };
const listPageGroup = (input: ListPageInput) => input.json?.filters?.[0]?.value;

test("loads distant groups only when scrolled into view", async ({ page, request }, info) => {
  const { base, view, groups } = await createGroupsFixture(request, {
    groups: 40,
    rowsPerGroup: 1,
    label: "Lazy groups",
  });
  const requests: ListPageInput[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/rpc/records/listPage")) requests.push(req.postDataJSON());
  });
  // Record the real observer's geometry before it activates a group. Loaded
  // rows and pending footers push later headers down, so the final layout
  // cannot tell us which headers were in reach when their requests started.
  await page.addInitScript(() => {
    const observations: { id: string; top: number; bottom: number; start: number; end: number }[] =
      [];
    Object.defineProperty(window, "__groupPrefetchObservations", { value: observations });
    const NativeObserver = window.IntersectionObserver;
    window.IntersectionObserver = class extends NativeObserver {
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        super((entries, observer) => {
          for (const entry of entries) {
            const id = entry.target.getAttribute("data-group-id");
            const scroller = entry.target.closest("[data-base-detail-scroll]");
            if (!entry.isIntersecting || !id || !scroller) continue;
            const bounds = scroller.getBoundingClientRect();
            observations.push({
              id,
              top: entry.boundingClientRect.top,
              bottom: entry.boundingClientRect.bottom,
              start: bounds.top - 200,
              end: bounds.bottom + 200,
            });
          }
          callback(entries, observer);
        }, options);
      }
    };
  });
  await page.goto(`/dashboard/local/base/${base.slug}/${view.slug}`);
  // Navigation waits for commit, before the streamed dashboard has bootstrapped.
  // Use this test's existing startup budget for the shell, then time row loading.
  await expect(page.getByTestId("base-sticky-toolbar")).toBeVisible({
    timeout: info.timeout,
  });
  await expect(page.getByText("Group 0 row 0", { exact: true })).toBeVisible();
  // 40 groups of one row stay below the virtualization threshold, so every
  // header is in the DOM; only those within the 200px prefetch margin of the
  // scroll container's bottom edge should have asked for rows.
  await expect.poll(() => requests.length).toBeGreaterThan(0);
  const inReach = await page.evaluate(() => {
    const observations = (
      window as Window & {
        __groupPrefetchObservations?: {
          id: string;
          top: number;
          bottom: number;
          start: number;
          end: number;
        }[];
      }
    ).__groupPrefetchObservations;
    if (!observations) throw new Error("Group visibility observations missing");
    return [
      ...new Set(
        observations
          .filter((entry) => entry.top <= entry.end && entry.bottom >= entry.start)
          .map((entry) => entry.id),
      ),
    ];
  });
  expect(inReach.length).toBeGreaterThan(0);
  expect(inReach.length).toBeLessThan(groups);
  expect(requests.length).toBeLessThanOrEqual(inReach.length);
  for (const input of requests) expect(inReach).toContain(listPageGroup(input));
  expect(requests.every((input) => input.json?.page === 1)).toBe(true);
  // The far end of the list has not been asked for.
  expect(requests.map(listPageGroup)).not.toContain(`c_${groups - 1}`);
  expect(requests.map(listPageGroup)).not.toContain(`c_${groups - 2}`);
  await shot(page, info, "lazy-01-initial-groups");

  await groupHeader(page, `c_${groups - 1}`).scrollIntoViewIfNeeded();
  await expect(page.getByText(`Group ${groups - 1} row 0`, { exact: true })).toBeVisible();
  expect(requests.map(listPageGroup)).toContain(`c_${groups - 1}`);
  await shot(page, info, "lazy-02-distant-group");
});

test("loads every group when IntersectionObserver is unavailable", async ({ page, request }) => {
  const { base, view, groups } = await createGroupsFixture(request, {
    groups: 12,
    rowsPerGroup: 1,
    label: "Eager groups",
  });
  // Older browsers keep the original eager-loading behaviour.
  await page.addInitScript(() => {
    Object.defineProperty(window, "IntersectionObserver", { value: undefined, configurable: true });
  });
  const requests: ListPageInput[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/rpc/records/listPage")) requests.push(req.postDataJSON());
  });
  await page.goto(`/dashboard/local/base/${base.slug}/${view.slug}`);
  await expect
    .poll(() => new Set(requests.map(listPageGroup)).size, { timeout: 30_000 })
    .toBe(groups);
});

test("keeps the visible group stable when a group above loads in a virtualized grid", async ({
  page,
  request,
}, info) => {
  // Keep distant groups outside the initial prefetch margin and make the last
  // group taller than the viewport. Otherwise scrolling to the bottom leaves
  // the held group inside the viewport, where inserting rows should move rows
  // below it rather than change the scroll anchor.
  const { base, view, groups } = await createGroupsFixture(request, {
    groups: 40,
    rowsPerGroup: 30,
    label: "Deep groups",
  });
  const last = groups - 1;
  const above = last - 1; // the group directly above the one we scroll to
  let releaseAbove: (() => void) | undefined;
  let aboveRequested = false;
  const gate = new Promise<void>((resolve) => {
    releaseAbove = resolve;
  });
  await page.route("**/api/rpc/records/listPage", async (route) => {
    if (listPageGroup(route.request().postDataJSON() as ListPageInput) === `c_${above}`) {
      aboveRequested = true;
      await gate;
    }
    await route.continue();
  });
  await page.goto(`/dashboard/local/base/${base.slug}/${view.slug}`);
  await expect(page.getByText("Group 0 row 29", { exact: true })).toBeVisible();

  const scroll = page.locator("[data-base-detail-scroll]");
  const anchor = page.getByText(`Group ${last} row 7`, { exact: true });
  // Jump straight to the end so the group above is skipped, not scrolled through.
  await expect
    .poll(
      async () => {
        await scroll.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        return anchor.count();
      },
      { timeout: 30_000 },
    )
    .toBe(1);
  await expect(anchor).toBeVisible();
  // The group above is within the prefetch margin: its request is now held open.
  await expect.poll(() => aboveRequested).toBe(true);
  const heldFooter = page.locator(`[data-testid="grid-group-footer"][data-group-id="c_${above}"]`);
  await expect
    .poll(async () => {
      const viewport = await scroll.boundingBox();
      const footer = await heldFooter.boundingBox();
      return Boolean(viewport && footer && footer.y + footer.height <= viewport.y);
    })
    .toBe(true);
  const before = await anchor.boundingBox();
  if (!before || !releaseAbove) throw new Error("Expected a visible anchor and a held request");
  await shot(page, info, "deep-01-before-previous-group");

  const response = page.waitForResponse(
    (candidate) =>
      candidate.url().includes("/api/rpc/records/listPage") &&
      listPageGroup(candidate.request().postDataJSON() as ListPageInput) === `c_${above}`,
  );
  releaseAbove();
  await response;
  // Wait for the insertion itself. The last row of the group above sits directly
  // over the group being read, so it only exists once those rows have been added;
  // checking the anchor before that would pass without exercising anything.
  await expect(page.getByText(`Group ${above} row 0`, { exact: true })).toHaveCount(1);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  // The row being read has not moved.
  const after = await anchor.boundingBox();
  expect(after).not.toBeNull();
  expect(Math.abs((after?.y ?? Number.NaN) - before.y)).toBeLessThan(10);
  await shot(page, info, "deep-02-after-previous-group");

  // Scrolling back up reveals the rows that were inserted above.
  await scroll.evaluate((element) => {
    element.scrollTop -= element.clientHeight;
  });
  await expect(page.getByText(`Group ${above} row 0`, { exact: true })).toBeVisible();
});

async function chooseSummary(page: Page, slug: string, option: string) {
  await footerCell(page, slug).click();
  await page.getByRole("menuitemradio", { name: option, exact: true }).click();
}

test.beforeAll(async ({ request }) => {
  fixture = await createFixture(request);
});

test("summaries count the whole view, and grouping splits it by stage", async ({
  page,
  request,
}, info) => {
  await page.goto(`/dashboard/local/base/${fixture.base.slug}/${fixture.view.slug}`);
  const grid = page.getByTestId("base-records-grid");
  await expect(grid.locator("[data-record-id]").first()).toBeVisible();

  // 1. Summaries: exact over all 58 records, not just the first page.
  await chooseSummary(page, "amount", "Sum");
  await expect(footerCell(page, "amount")).toContainText("1100");
  await chooseSummary(page, "notes", "Percent filled");
  // 28 lead notes + the won deal's = 29 of 58.
  await expect(footerCell(page, "notes")).toContainText("50%");
  await expect(page.getByTestId("grid-summary-count")).toHaveText("58 records");
  // A checkbox counts checked boxes, never "filled": 14 hot leads + the won deal = 15 of 58.
  await footerCell(page, "hot").click();
  await expect(
    page.getByRole("menuitemradio", { name: "Percent filled", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("menuitemradio", { name: "Percent checked", exact: true }).click();
  await expect(footerCell(page, "hot")).toContainText("26%");
  await shot(page, info, "01-summaries");

  // 2. Group by Stage.
  await page.getByTestId("group-control").click();
  await page.getByTestId("group-option-stage").check();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(groupHeader(page, "c_lead")).toBeVisible();
  const headerIds = await page
    .getByTestId("grid-group-header")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-group-id")));
  expect(headerIds).toEqual(["c_lead", "c_won", "__empty__"]);
  await expect(groupHeader(page, "c_lead").getByTestId("grid-group-count")).toHaveText(
    String(LEAD_ROWS),
  );
  await expect(groupHeader(page, "c_won").getByTestId("grid-group-count")).toHaveText("1");
  // Per-group sums sit in the header row, under the Amount column.
  await expect(groupHeader(page, "c_lead").locator('[data-summary-field="amount"]')).toContainText(
    String(LEAD_ROWS * 10),
  );
  // No page numbers in a grouped table.
  await expect(page.getByRole("link", { name: "Go to next page", exact: true })).toHaveCount(0);
  const saved = await json<ViewVO[]>(await request.get(`/api/v1/bases/${fixture.base.id}/views`));
  expect(saved.find((view) => view.id === fixture.view.id)?.config).toMatchObject({
    groupBy: [{ fieldSlug: "stage", direction: "asc" }],
    fieldSummaries: { amount: "sum", notes: "percent_filled", hot: "percent_checked" },
  });
  await shot(page, info, "02-grouped");

  // 3. Load more inside the Lead group: the first page holds 50 of its rows.
  const leadRows = grid.locator('[data-cell-field="title"]').filter({ hasText: /Lead \d+/ });
  await expect(leadRows).toHaveCount(50);
  await expect(page.getByTestId("grid-group-load-more")).toHaveText(`Load ${LEAD_ROWS - 50} more`);
  await page.getByTestId("grid-group-load-more").click();
  await expect(leadRows).toHaveCount(LEAD_ROWS);
  await expect(page.getByTestId("grid-group-load-more")).toHaveCount(0);
  await shot(page, info, "03-load-more");

  // 4. Collapse and expand.
  await groupHeader(page, "c_lead").getByTestId("grid-group-toggle").click();
  await expect(grid.getByText("Lead 01", { exact: true })).toHaveCount(0);
  await expect(grid.getByText("Won deal", { exact: true })).toBeVisible();
  await shot(page, info, "04-collapsed");
  await groupHeader(page, "c_lead").getByTestId("grid-group-toggle").click();
  await expect(grid.getByText("Lead 01", { exact: true })).toBeVisible();

  // 5. Edit the won deal's stage inline: it moves to Lost after the refetch.
  const stageCell = page.locator(`[data-grid-cell="${fixture.wonId}::stage"]`);
  await stageCell.scrollIntoViewIfNeeded();
  await stageCell.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("option", { name: "Lost", exact: true }).click();
  await expect(groupHeader(page, "c_lost")).toBeVisible({ timeout: 30_000 });
  await expect(groupHeader(page, "c_won")).toHaveCount(0);
  await expect(groupHeader(page, "c_lost").getByTestId("grid-group-count")).toHaveText("1");
  const order = await page
    .getByTestId("grid-group-header")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-group-id")));
  expect(order).toEqual(["c_lead", "c_lost", "__empty__"]);
  await shot(page, info, "05-moved-group");

  // 6. A reload keeps everything: it is saved in the view, not the session.
  await page.reload();
  await expect(groupHeader(page, "c_lost")).toBeVisible();
  await expect(footerCell(page, "amount")).toContainText("1100");
});

test("a failed later group page keeps its rows and can retry", async ({ page }, info) => {
  await splitBatches(page);
  await page.goto("/dashboard/local");
  const entry = page.getByRole("link", { name: fixture.base.name, exact: true }).first();
  await expect(entry).toBeVisible();
  await shot(page, info, "recovery-01-home-entry");
  await entry.click();
  await page.locator(`a[href$="/${fixture.view.slug}"]`).first().click();

  const grid = page.getByTestId("base-records-grid");
  const leadRows = grid.locator('[data-cell-field="title"]').filter({ hasText: /Lead \d+/ });
  await expect(leadRows).toHaveCount(50);
  const loadMore = page
    .locator('[data-testid="grid-group-footer"][data-group-id="c_lead"]')
    .getByTestId("grid-group-load-more");
  await loadMore.scrollIntoViewIfNeeded();
  await shot(page, info, "recovery-02-first-page");

  // Fail every automatic attempt until the person explicitly chooses Retry.
  // Ordinary reads, including the retry, still hit the real local server.
  let failSecondPage = true;
  let injectedFailures = 0;
  await page.route("**/api/rpc/records/listPage", async (route) => {
    const input = route.request().postDataJSON() as { json?: { page?: number } };
    if (failSecondPage && input.json?.page === 2) {
      injectedFailures += 1;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ code: "SERVICE_UNAVAILABLE", message: "Injected page failure" }),
      });
      return;
    }
    await route.continue();
  });
  await loadMore.click();
  const footer = page.locator('[data-testid="grid-group-footer"][data-group-id="c_lead"]');
  const retry = footer.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeVisible({ timeout: 30_000 });
  expect(injectedFailures).toBeGreaterThan(0);
  await expect(leadRows).toHaveCount(50);
  await expect(footer.getByRole("alert")).toBeVisible();
  await shot(page, info, "recovery-03-error-keeps-rows");

  failSecondPage = false;
  await retry.click();
  await expect(leadRows).toHaveCount(LEAD_ROWS);
  await expect(retry).toHaveCount(0);
  await expect(groupHeader(page, "c_lead").getByTestId("grid-group-count")).toHaveText(
    String(LEAD_ROWS),
  );
  await shot(page, info, "recovery-04-retry-restores-remaining");
  await groupHeader(page, "c_lead").getByTestId("grid-group-toggle").click();
  await expect(leadRows).toHaveCount(0);
  await groupHeader(page, "c_lead").getByTestId("grid-group-toggle").click();
  await expect(leadRows).toHaveCount(LEAD_ROWS);
});

test("a saved reverse-relation summary counts linked rows in each group", async ({
  page,
  request,
}, info) => {
  const reverseSlug = "related_links";
  // A summary may be saved before its field during template installation.
  // It starts working once the reverse field is created.
  const view = await json<ViewVO>(
    await request.post("/api/v1/views/change-requests", {
      data: {
        operation: "create",
        baseId: fixture.base.id,
        name: "Related pipeline",
        slug: "related-pipeline",
        autoMerge: true,
        config: {
          groupBy: [{ fieldSlug: "stage", direction: "asc" }],
          fieldSummaries: { amount: "sum", [reverseSlug]: "filled" },
        },
      },
    }),
  );
  const sources = await json<BaseVO>(
    await request.post("/api/v1/bases", {
      data: {
        name: `Follow-ups ${Date.now()}`,
        slug: `follow-ups-${Date.now()}`,
        autoMerge: true,
        fields: [
          { slug: "title", name: "Title", type: "text" },
          {
            slug: "deal",
            name: "Deal",
            type: "relation",
            options: { targetBaseId: fixture.base.id, multiple: false },
          },
        ],
      },
    }),
  );
  const forward = sources.fields.find((field) => field.slug === "deal");
  if (!forward) throw new Error("Expected forward Deal field");
  await json<ChangeRequestVO>(
    await request.post(`/api/v1/bases/${fixture.base.id}/fields/change-requests`, {
      data: {
        operation: "create",
        slug: reverseSlug,
        name: "Follow-ups",
        type: "relation",
        options: { reverseOfFieldId: forward.id },
        autoMerge: true,
      },
    }),
  );

  // Two links to the same record count as one filled row, not two links.
  const bulk = await json<ChangeRequestVO>(
    await request.post(`/api/v1/bases/${sources.id}/records/bulk-change-request`, {
      data: {
        records: [
          { title: "First follow-up", deal: fixture.wonId },
          { title: "Second follow-up", deal: fixture.wonId },
        ],
      },
    }),
  );
  await reviewOne(request, bulk.id, "approved");
  await mergeOne(request, bulk.id);

  await page.goto("/dashboard/local");
  await page.getByRole("link", { name: fixture.base.name, exact: true }).first().click();
  await page.locator(`a[href$="/${view.slug}"]`).first().click();
  await expect(groupHeader(page, "c_lead")).toBeVisible();
  await expect(footerCell(page, "amount")).toContainText("1100");
  const reverseFooter = footerCell(page, reverseSlug);
  await reverseFooter.scrollIntoViewIfNeeded();
  await expect(reverseFooter.locator("[data-summary-fn]")).toHaveAttribute(
    "data-summary-fn",
    "filled",
  );
  await expect(reverseFooter.locator("[data-summary-value]")).toHaveAttribute(
    "data-summary-value",
    "1",
  );
  await expect(
    groupHeader(page, "c_lead").locator(
      `[data-summary-field="${reverseSlug}"] [data-summary-value]`,
    ),
  ).toHaveAttribute("data-summary-value", "0");
  await expect(
    groupHeader(page, "c_lost").locator(
      `[data-summary-field="${reverseSlug}"] [data-summary-value]`,
    ),
  ).toHaveAttribute("data-summary-value", "1");
  await shot(page, info, "reverse-01-grouped-summary");

  // Changing another summary preserves the reverse summary on save and reload.
  await chooseSummary(page, "amount", "Max");
  await expect(footerCell(page, "amount")).toContainText("500");
  await expect
    .poll(async () => {
      const views = await json<ViewVO[]>(
        await request.get(`/api/v1/bases/${fixture.base.id}/views`),
      );
      return views.find((item) => item.id === view.id)?.config.fieldSummaries;
    })
    .toEqual({ amount: "max", [reverseSlug]: "filled" });
  await page.reload();
  await expect(groupHeader(page, "c_lead")).toBeVisible();
  await expect(footerCell(page, "amount")).toContainText("500");
  await expect(footerCell(page, reverseSlug).locator("[data-summary-value]")).toHaveAttribute(
    "data-summary-value",
    "1",
  );
  await shot(page, info, "reverse-02-summary-saved");
});
