import { expect, test } from "./_fixtures";

// A new user's first-session WALKTHROUGH of the seeded (db:seed:all) workspace,
// recorded to video as one continuous tour of the approval-first knowledge base:
//   land on the dashboard → browse a content base and its saved views → tour the
//   Field Type Lab schema → search the seeded content → check the activity feed.
//
// This spec is read-only on purpose, so the recording is deterministic. The
// create → approve → merge WRITE flow (composing a record through the form and
// merging it) is covered — and recorded — by field-type-lab.spec.ts. Browser-driven
// writes are kept out of this multi-page tour because the local single-connection
// PGLite dev DB intermittently 500s a write that overlaps the SPA's background list
// refetches (the same reason review-experience.spec.ts performs its writes over the
// API); against a concurrency-capable DB the writes work inline here too.
//
// Recorded clip lands at apps/busabase/test-results/<slug>/video.webm.
// Run it (proxies off so Chromium can reach localhost):
//   cp .env.example .env && pnpm db:migrate && pnpm db:seed:all
//   PORT=15419 pnpm dev
//   env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY \
//     NO_PROXY=localhost,127.0.0.1,::1 \
//     pnpm exec playwright test tests/e2e/new-user-journey.spec.ts

test.use({
  viewport: { width: 1280, height: 800 },
  // Record the whole journey; slow the actions down so the clip is watchable.
  video: { mode: "on", size: { width: 1280, height: 800 } },
  launchOptions: { slowMo: 250 },
});

test("a new user tours the approval-first knowledge base", async ({ page }) => {
  await test.step("lands on Home — the pinned nav and the workspace menu", async () => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/dashboard\/local\/home/);
    await expect(page.getByRole("link", { exact: true, name: "Home" })).toBeVisible();
    // The resting sidebar is Home, Search and the node tree. The Inbox, the tasks,
    // Activity/Archive/Assets are workspace-menu destinations, and only appear
    // as a single contextual row once you're actually inside one of them.
    await expect(page.getByRole("link", { exact: true, name: "Inbox" })).toHaveCount(0);
    await expect(page.getByRole("link", { exact: true, name: "Activity" })).toHaveCount(0);
    await expect(page.getByRole("link", { exact: true, name: "Assets" })).toHaveCount(0);
    await expect(page.getByRole("link", { exact: true, name: "CMS" })).toBeVisible();
    await page.getByRole("button", { name: /Busabase/ }).click();
    await expect(page.getByRole("menuitem", { name: "Inbox" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Activity" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Archive" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Assets" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Graph View" })).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("browses the Posts base and its saved views", async () => {
    await page.goto("/dashboard/local/base/blog");
    // A Base opens on its leftmost saved view — there is no unsaved "All" tab.
    await expect(page).toHaveURL(/\/dashboard\/local\/base\/blog\/all-records$/);
    await expect(page.locator("[data-topbar-current-item]")).toHaveText("Posts");
    await expect(
      page.getByTestId("base-view-tabs").getByRole("link", { exact: true, name: "All records" }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("link", { exact: true, name: "All" })).toHaveCount(0);
    await expect(page.getByRole("link", { exact: true, name: "Ready to publish" })).toBeVisible();
    await expect(page.getByRole("link", { exact: true, name: "Drafts" })).toBeVisible();
    // Approval-first: the base renders its records view (empty-state when nothing
    // has merged yet, or rows once it has). Assert the always-present "New record"
    // affordance rather than the empty-state text, so this stays order-independent
    // of the write specs that merge blog records into the shared seed.
    await expect(page.getByRole("link", { name: "New record" })).toBeVisible();
  });

  await test.step("switches between the base's saved views", async () => {
    await page.getByRole("link", { exact: true, name: "Ready to publish" }).click();
    await expect(page).toHaveURL(/\/dashboard\/local\/base\/blog\/ready-to-publish$/);
    await page.getByRole("link", { exact: true, name: "Drafts" }).click();
    await expect(page).toHaveURL(/\/dashboard\/local\/base\/blog\/drafts$/);
  });

  await test.step("tours the Field Type Lab — one column per field type", async () => {
    await page.goto("/dashboard/local/base/field-type-lab");
    await expect(page.locator("[data-topbar-current-item]")).toHaveText("Field Type Lab");
    // Scope to the grid: the in-view Find control also lists every field name
    // as an <option>, so a page-wide getByText("Number") is ambiguous.
    const grid = page.getByTestId("base-records-grid");
    await expect(grid.getByText("Number", { exact: true })).toBeVisible();
    await expect(grid.getByText("Select", { exact: true })).toBeVisible();
    await expect(grid.getByText("Relation").first()).toBeVisible();
  });

  await test.step("searches the seeded knowledge base", async () => {
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    // Addressed by ROLE, not by placeholder: the placeholder is marketing copy
    // and renaming it (to "Search apps, skills, records, bases, change
    // requests…") broke this line with a 60s timeout that named a locator
    // rather than the copy change that caused it. The combobox role is what
    // this step actually depends on.
    await page.getByRole("dialog").getByRole("combobox", { name: "Search" }).fill("agent");
    // No tab assertion here on purpose — see busabase-smoke.spec.ts. The dialog
    // moved from tabs to sections, so `getByRole("tab", …)` addresses something
    // that no longer exists; the result assertion below is the substance.
    // Addressed by `data-search-result` — see busabase-smoke.spec.ts: the row
    // carries an explicit role="option", so no `getByRole("button")` can match
    // it, and its accessible name ("<emoji> <name> <slug>") is decoration.
    await expect(
      page.getByRole("dialog").locator('[data-search-result="Agent Integrations"]'),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("checks the workspace activity feed", async () => {
    await page.goto("/dashboard/local/activity");
    await expect(page.locator('[data-dashboard-scroll="activity"]')).toBeVisible();
    // No "N change requests · M operations · K records" summary line is
    // rendered anymore (messages.activity.activityStats is defined in i18n
    // but unused by the component — dead copy from a past redesign); assert
    // the per-entry feed itself instead, which is what actually proves the
    // seed's activity shows up.
    await expect(
      page.getByRole("link", { name: /Change request|operation|Record/i }).first(),
    ).toBeVisible();
  });
});
