import { chooseOption, expect, test } from "./_fixtures";

test("REST OPTIONS advertises node change-request methods", async ({ request }, testInfo) => {
  const baseURL = String(testInfo.project.use.baseURL ?? "http://localhost:15419");
  const response = await request.fetch(
    new URL("/api/v1/nodes/change-requests", baseURL).toString(),
    {
      method: "OPTIONS",
    },
  );

  expect(response.status()).toBe(204);
  expect(response.headers()["access-control-allow-methods"]).toContain("POST");
  expect(response.headers()["access-control-allow-methods"]).toContain("OPTIONS");
});

test("Install from GitHub lives in the workspace menu", async ({ page }) => {
  await page.goto("/dashboard/local");
  await expect(page.getByRole("link", { name: "Install from GitHub" })).toHaveCount(0);

  await page.getByRole("button", { name: /Local Busabase.*Local/ }).click();
  await expect(page.getByRole("menuitem", { name: "Archive" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Assets" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Install from GitHub" })).toBeVisible();

  await page.getByRole("menuitem", { name: "Install from GitHub" }).click();
  await expect(page.getByRole("dialog", { name: "Install from GitHub" })).toBeVisible();
});

test("dashboard routes render the review-first seeded experience", async ({ page }) => {
  // A bare `/dashboard/local` lands on Home (the digest), not Inbox.
  await page.goto("/dashboard/local");
  await expect(page).toHaveURL(/\/dashboard\/local\/home$/);
  await expect(page.getByRole("button", { name: /Local Busabase.*Local/ })).toBeVisible();
  await expect(page.getByRole("link", { exact: true, name: "Home" })).toBeVisible();
  // What needs the reader is on Home itself. The pages behind it are
  // workspace-menu destinations, not permanent sidebar rows.
  await expect(page.getByRole("link", { exact: true, name: "Inbox" })).toHaveCount(0);
  await expect(page.getByRole("link", { exact: true, name: "Tasks" })).toHaveCount(0);
  await expect(page.getByRole("link", { exact: true, name: "Activity" })).toHaveCount(0);
  await expect(page.getByRole("link", { exact: true, name: "Assets" })).toHaveCount(0);
  await page.getByRole("button", { name: /Local Busabase.*Local/ }).click();
  await expect(page.getByRole("menuitem", { name: "Inbox" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Tasks" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Calendar" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Activity" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Archive" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Assets" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Graph View" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Assets" }).click();
  await expect(page).toHaveURL(/\/dashboard\/local\/assets$/);
  // Back to the review queue explicitly — Inbox is no longer what a bare
  // `/dashboard/local` resolves to, and the "For review N" tab below is its content.
  await page.goto("/dashboard/local/inbox");
  // Seeded tree: CMS holds the four standard CMS Bases; Marketing also holds Agent Integrations.
  // Folders collapse by default, each with its own "Toggle" — expand per folder.
  await expect(page.getByRole("link", { exact: true, name: "CMS" })).toBeVisible();
  await expect(page.getByRole("link", { exact: true, name: "Marketing" })).toBeVisible();
  const cmsFolder = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { exact: true, name: "CMS" }) });
  await cmsFolder.getByRole("button", { name: "Toggle" }).click();
  await expect(page.getByRole("link", { exact: true, name: "Posts" })).toBeVisible();
  const marketingFolder = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { exact: true, name: "Marketing" }) });
  await marketingFolder.getByRole("button", { name: "Toggle" }).click();
  await expect(page.getByRole("link", { exact: true, name: "Social Content" })).toBeVisible();
  await expect(page.getByRole("link", { exact: true, name: "Newsletter" })).toBeVisible();
  await expect(page.getByRole("link", { exact: true, name: "Agent Integrations" })).toBeVisible();

  // The inbox lists review items (count is client-rendered). Assert the structural
  // "For review N" tab rather than specific CR risk-badge previews, whose copy churns
  // with the seed.
  await expect(page.getByRole("link", { name: /For review \d+/ })).toBeVisible();

  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  // Addressed by ROLE, not by placeholder: the placeholder is marketing copy
  // and renaming it (to "Search apps, skills, records, bases, change
  // requests…") broke this line with a 60s timeout that named a locator
  // rather than the copy change that caused it. The combobox role is what
  // this step actually depends on.
  await page.getByRole("dialog").getByRole("combobox", { name: "Search" }).fill("agent");
  // No tab assertion here on purpose. This line used to be
  // `getByRole("tab", { name: /Recent/ })` with aria-selected, which stopped
  // existing the moment the dialog moved from tabs to sections — the sections
  // are plain headings with no role, so there is nothing durable to address.
  // The assertion below is what this step was ever really checking: that
  // typing resolves a concrete seeded node.
  // Addressed by the row's own `data-search-result`, the same hook
  // recent-node-history.spec.ts settled on. Role does not work here: the row is
  // a <button> element carrying an explicit role="option" (it sits in a
  // role="listbox"), and an explicit role REPLACES the implicit one — so
  // `getByRole("button")` can never match it, however the name is written. The
  // accessible name is unstable anyway ("<emoji> <name> <slug>").
  await expect(
    page.getByRole("dialog").locator('[data-search-result="Agent Integrations"]'),
  ).toBeVisible();

  await page.goto("/dashboard/local/activity");
  await expect(page.locator('[data-dashboard-scroll="activity"]')).toBeVisible();
  // The activity feed no longer renders a "N change requests · M operations ·
  // K records" summary line (messages.activity.activityStats is defined in
  // i18n but unused by the component — dead copy from a past redesign); the
  // per-entry feed itself is what actually proves the seed's activity shows
  // up, same as the assertion right below.
  await expect(
    page.getByRole("link", { name: /Change request|operation|Record/i }).first(),
  ).toBeVisible();

  await page.goto("/dashboard/local/base/blog");
  // The bare Base route opens the leftmost saved view (no pseudo "All" tab).
  await expect(page).toHaveURL(/\/dashboard\/local\/base\/blog\/all-records$/);
  await expect(page.locator("[data-topbar-current-item]")).toHaveText("Posts");
  await expect(page.getByRole("link", { exact: true, name: "All" })).toHaveCount(0);
  await expect(page.getByRole("link", { exact: true, name: "All records" })).toBeVisible();
  await expect(page.getByRole("link", { exact: true, name: "Ready to publish" })).toBeVisible();
  await expect(page.getByRole("link", { exact: true, name: "Drafts" })).toBeVisible();
  // The seeded blog base renders canonical records; switching saved views changes
  // the URL and re-filters. Assert structure/behaviour, not volatile seed content.
  await expect(page.getByRole("link", { name: "New record" })).toBeVisible();

  await page.getByRole("link", { exact: true, name: "Ready to publish" }).click();
  await expect(page).toHaveURL(/\/dashboard\/local\/base\/blog\/ready-to-publish$/);
  await expect(page.locator("[data-topbar-current-item]")).toHaveText("Posts");

  await page.getByRole("link", { exact: true, name: "Drafts" }).click();
  await expect(page).toHaveURL(/\/dashboard\/local\/base\/blog\/drafts$/);
  await expect(page.locator("[data-topbar-current-item]")).toHaveText("Posts");

  // Create a record as a Change Request (the "Submit Request" action, which lives
  // behind the split button's "More submit options" dropdown — "Submit Now" is the
  // primary immediate-merge action by default).
  await page.goto("/dashboard/local/base/blog/new");
  await expect(page.getByText("New Posts record")).toBeVisible();
  await page.getByLabel("Title", { exact: true }).fill("Smoke test AI market note");
  await page
    .getByLabel("Body", { exact: true })
    .fill("A browser smoke test creates this change request note.");
  await chooseOption(page, "Status", "Draft / 草稿");
  await page.getByLabel("Path", { exact: true }).fill("/blog/smoke-test-ai-market-note");
  await page.getByLabel("Slug", { exact: true }).fill("smoke-test-ai-market-note");
  await chooseOption(page, "Locale", "English / 英文");
  // A required number: since empty numbers stay empty instead of becoming 0
  // (#8048), leaving it blank fails the form's required check.
  await page.getByLabel("Schema version", { exact: true }).fill("1");
  await page.getByRole("button", { name: "More submit options" }).click();
  await page.getByRole("menuitem", { name: "Submit Request" }).click();
  await expect(page).toHaveURL(/\/dashboard\/local\/inbox\/crq/);
  await expect(
    page.getByRole("heading", { name: "Smoke test AI market note" }).first(),
  ).toBeVisible();
  await expect(page.getByText("Waiting for your review")).toBeVisible();

  // Create + merge in one step via the primary "Submit Now" action.
  await page.goto("/dashboard/local/base/blog/new");
  await expect(page.getByText("New Posts record")).toBeVisible();
  await page.getByLabel("Title", { exact: true }).fill("Smoke direct merge AI note");
  await page
    .getByLabel("Body", { exact: true })
    .fill("A browser smoke test creates and merges this note.");
  await chooseOption(page, "Status", "Draft / 草稿");
  await page.getByLabel("Path", { exact: true }).fill("/blog/smoke-direct-merge-ai-note");
  await page.getByLabel("Slug", { exact: true }).fill("smoke-direct-merge-ai-note");
  await chooseOption(page, "Locale", "English / 英文");
  await page.getByLabel("Schema version", { exact: true }).fill("1");
  await page.getByRole("button", { name: "Submit Now" }).click();
  await expect(page).toHaveURL(/\/dashboard\/local\/base\/blog\/rec/);
  await expect(page.getByRole("heading", { name: "Smoke direct merge AI note" })).toBeVisible();
  await expect(page.getByText("Lineage", { exact: true })).toBeVisible();

  // Edit opens the record form; delete lives behind the record "⋯" (<details>) menu.
  await page.getByRole("link", { exact: true, name: "Edit" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toBeVisible();
  await page.goBack();
  await page.locator("details").filter({ hasText: "Delete change request" }).first().click();
  await page.getByRole("button", { name: "Delete & Merge" }).click();
  await expect(page.getByText("Delete and merge now?")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { name: "Smoke direct merge AI note" })).toBeVisible();

  await page.goto("/dashboard/local/inbox/crq_seed_newsletter_html_brief");
  await expect(page.getByText("What will change")).toBeVisible();
  // Expand the long-text operation; its title varies with the seed.
  await page
    .getByRole("button", { name: /Weekend briefing/ })
    .first()
    .click();
  // This seeded briefing is short enough to render in full: rich previews only
  // collapse behind "Show full" past a much taller threshold, so asserting the
  // toggle here would test the seed's length rather than the product. The
  // collapse chrome is covered by `record-detail-scroll.spec.ts`, against
  // content that test makes long itself.
  await expect(page.getByText("Local data control is becoming a buyer requirement.")).toBeVisible();
  // HTML is rendered safely — no raw script leaks through.
  await expect(page.getByText("alert('unsafe')")).toHaveCount(0);

  await page.goto("/dashboard/local/inbox/crq_seed_view_ready");
  await expect(page.getByRole("heading", { name: "Ready with sources" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Update view.*Ready with sources/ })).toBeVisible();
  await expect(page.getByText("Source URL is not empty")).toBeVisible();
  await expect(page.getByText("filter").first()).toBeVisible();
});
