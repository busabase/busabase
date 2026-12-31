import type { Page } from "./_fixtures";
import { expect, test } from "./_fixtures";

// The workbench landing page. Inbox used to be where an unqualified visit
// resolved, which greeted anyone without a pending review — and every brand-new
// user — with an empty queue. Home is a digest instead, and the four workspace
// destinations moved into the Space Selector so the resting sidebar is just
// Home + Search + the node tree.

// `Page` comes from the fixtures rather than being derived from `typeof test`:
// `test` is overloaded, so `Parameters<...>[1]` lands on the `TestDetails`
// overload instead of the body function, and every use of the helper then
// degrades to `never`.
const spaceSelector = (page: Page) => page.getByRole("button", { name: /Local Busabase.*Local/ });

test("an unqualified visit lands on Home, not Inbox", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/dashboard\/local\/home$/);
  await expect(page.getByRole("link", { exact: true, name: "Home" })).toBeVisible();
});

test("Home shows the review / recent / activity digest", async ({ page }) => {
  await page.goto("/dashboard/local/home");

  // "Recently visited" and "Recent activity" always render (each carries its own
  // empty hint). The pending-review section is deliberately conditional, so it is
  // asserted in the seeded-workspace test below rather than here.
  await expect(page.getByRole("heading", { name: "Recently visited" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recent activity" })).toBeVisible();
  await expect(page.getByRole("link", { name: /View all activity/ })).toBeVisible();
});

test("Home surfaces the seeded review queue and links out to Inbox", async ({ page }) => {
  await page.goto("/dashboard/local/home");

  // The seed always leaves change requests in review, so this section renders.
  const needsYou = page.locator('[data-home-section="needs-you"]');
  await expect(needsYou.getByRole("heading", { name: "Waiting for you" })).toBeVisible();
  await expect(needsYou.getByText("Waiting for your review").first()).toBeVisible();
  // The same number everywhere.
  const count = await page
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { exact: true, name: "Home" }) })
    .locator('[data-sidebar="menu-badge"]')
    .innerText();
  await needsYou.getByRole("link", { name: "Open Inbox" }).click();
  await expect(page).toHaveURL(/\/dashboard\/local\/inbox/);
  await expect(
    page.getByTestId("list-tabs").getByRole("link", { name: `All ${count}` }),
  ).toBeVisible();
});

test("the resting sidebar is Home and Search, the rest is in the workspace menu", async ({
  page,
}) => {
  await page.goto("/dashboard/local/home");
  await expect(page.getByRole("link", { exact: true, name: "Home" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Search" })).toBeVisible();

  const inTheMenu = ["Inbox", "Tasks", "Calendar", "Activity", "Archive", "Assets"];
  for (const moved of inTheMenu) {
    await expect(page.getByRole("link", { exact: true, name: moved })).toHaveCount(0);
  }

  await spaceSelector(page).click();
  for (const moved of inTheMenu) {
    await expect(page.getByRole("menuitem", { exact: true, name: moved })).toBeVisible();
  }
});

test("entering a workspace destination adds exactly one contextual row, which lingers", async ({
  page,
}) => {
  await page.goto("/dashboard/local/home");
  await spaceSelector(page).click();
  await page.getByRole("menuitem", { exact: true, name: "Archive" }).click();
  await expect(page).toHaveURL(/\/dashboard\/local\/archived$/);

  // ONE row — not the whole set.
  await expect(page.getByRole("link", { exact: true, name: "Archive" })).toBeVisible();
  for (const other of ["Activity", "Assets"]) {
    await expect(page.getByRole("link", { exact: true, name: other })).toHaveCount(0);
  }

  // It survives wandering off into a Base: the round trip "look something up →
  // go check the data → back" must not cost another trip through the menu.
  await page.goto("/dashboard/local/base/blog");
  await expect(page.locator("[data-topbar-current-item]")).toHaveText("Posts");
  await expect(page.getByRole("link", { exact: true, name: "Archive" })).toBeVisible();

  // Visiting a different destination REPLACES it rather than stacking, so the
  // sidebar can never regrow into the shortcut list this design removed.
  await page.goto("/dashboard/local/activity");
  await expect(page.getByRole("link", { exact: true, name: "Activity" })).toBeVisible();
  await expect(page.getByRole("link", { exact: true, name: "Archive" })).toHaveCount(0);
});

test("Recently visited fills in from nodes you open", async ({ page }) => {
  // A fresh context has an empty known-node cache, so Home shows the hint first.
  await page.goto("/dashboard/local/home");
  await expect(page.getByText(/Bases and documents you open will show up here/)).toBeVisible();

  await page.goto("/dashboard/local/base/blog");
  await expect(page.locator("[data-topbar-current-item]")).toHaveText("Posts");

  await page.goto("/dashboard/local/home");
  await expect(page.getByText(/Bases and documents you open will show up here/)).toHaveCount(0);
  const recentSection = page.locator('[data-home-section="recent"]');
  await expect(recentSection.getByRole("link", { exact: true, name: "Posts" })).toBeVisible();
});

test("Inbox remains a fully working page of its own", async ({ page }) => {
  await page.goto("/dashboard/local/inbox");
  await expect(page.getByTestId("list-tabs").getByRole("link", { name: /^All/ })).toBeVisible();
});

test("each kind in the Inbox leads to the page that has all of it", async ({ page }) => {
  await page.goto("/dashboard/local/inbox");
  const kinds = page.getByTestId("list-tabs");
  for (const [kind, all, path, title] of [
    [/^Tasks/, "All tasks", /\/tasks\?/, "Tasks"],
    [/^Change requests/, "All change requests", /\/change-requests\?/, "Change requests"],
    [/^Comments/, "All comments", /\/comments\?/, "Comments"],
  ] as const) {
    await kinds.getByRole("link", { name: kind }).click();
    await page.getByTestId("list-toolbar").getByRole("link", { name: all }).click();
    await expect(page).toHaveURL(path);
    await expect(page.locator("[data-topbar-current-item]")).toHaveText(title);
    await page.goBack();
    await expect(kinds.getByRole("link", { name: kind })).toHaveAttribute("aria-current", "page");
  }
});

test("addresses from before the pages were split still open the right list", async ({ page }) => {
  for (const [old, now, tab] of [
    ["inbox?view=review", /\/change-requests\?.*changeList=review/, /^For review/],
    ["inbox?view=merged", /\/change-requests\?.*changeList=merged/, /^Merged/],
    ["inbox?view=mentions", /\/comments\?.*commentList=mentions/, /^Mentions you/],
  ] as const) {
    await page.goto(`/dashboard/local/${old}`);
    await expect(page).toHaveURL(now);
    await expect(page.getByTestId("list-tabs").getByRole("link", { name: tab })).toHaveAttribute(
      "aria-current",
      "page",
    );
  }
});
