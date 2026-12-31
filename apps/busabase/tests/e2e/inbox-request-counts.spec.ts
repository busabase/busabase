import { type APIRequestContext, cmsPostFields, expect, json, test, unique } from "./_fixtures";

interface BaseVO {
  id: string;
  slug: string;
}

interface NodeVO {
  id: string;
  children?: NodeVO[];
}

const snapshotRequest = (url: string) => /changeRequests(?:%2F|\/|\.)inboxSnapshot/i.test(url);
const legacyInboxRequest = (url: string) =>
  /changeRequests(?:%2F|\/|\.)(?:counts|reviewCount|listPage|list)(?:\?|%3F|$)/i.test(url);

const reviewCountRequest = (url: string) =>
  /changeRequests(?:%2F|\/|\.)reviewCount(?:\?|%3F|$)/i.test(url);

const logicalRpcUrls = (url: string, postData: string | null): string[] => {
  if (!url.includes("/api/rpc")) return [];
  if (!url.includes("/__batch__") || !postData) return [url];
  try {
    const batch = JSON.parse(postData) as Array<{ url?: unknown }>;
    return batch.flatMap((entry) => (typeof entry.url === "string" ? [entry.url] : []));
  } catch {
    // Keep an unparsable batch visible to the assertions instead of silently
    // treating it as zero RPCs.
    return [url];
  }
};

const getBlogBase = async (request: APIRequestContext) => {
  const bases = await json<BaseVO[]>(await request.get("/api/v1/bases"));
  const base = bases.find((candidate) => candidate.slug === "blog");
  if (!base) throw new Error("Blog base not found - seed the E2E database first");
  return base;
};

const flattenNodes = (nodes: NodeVO[]): NodeVO[] =>
  nodes.flatMap((node) => [node, ...flattenNodes(node.children ?? [])]);

test("Home and the Inbox read one list, and follow what is decided elsewhere", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(180_000);
  const calls: string[] = [];
  page.on("request", (browserRequest) => {
    calls.push(...logicalRpcUrls(browserRequest.url(), browserRequest.postData()));
  });
  const waitingNow = async () =>
    (await json<{ needsYou: { count: number } }>(await request.get("/api/v1/waiting?scope=space")))
      .needsYou.count;
  const needsYou = page.locator('[data-home-section="needs-you"]');
  const badge = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { exact: true, name: "Home" }) })
    .locator('[data-sidebar="menu-badge"]');
  const showsEverywhere = async (count: number) => {
    if (count > 0) {
      await expect(badge).toHaveText(String(count));
      await expect(needsYou).toContainText(new RegExp(`Waiting for you\\s*${count}`));
    } else {
      await expect(badge).toHaveCount(0);
      await expect(needsYou).toHaveCount(0);
    }
  };

  await page.goto("/");
  await expect(page).toHaveURL(/\/dashboard\/local\/home$/);
  const baseline = await waitingNow();
  await showsEverywhere(baseline);
  // None of the older lists and counts beside it.
  expect(calls.filter((url) => snapshotRequest(url) || legacyInboxRequest(url))).toHaveLength(0);
  await page.screenshot({ path: testInfo.outputPath("01-home-waiting.png"), fullPage: true });

  const blog = await getBlogBase(request);
  const proposal = await json<{ id: string }>(
    await request.post(`/api/v1/bases/${blog.id}/change-requests`, {
      data: {
        fields: cmsPostFields({ title: unique("Review badge"), body: "Review badge fixture." }),
        submittedBy: "e2e-agent",
        autoMerge: false,
      },
    }),
  );
  try {
    await showsEverywhere(baseline + 1);
    await page.screenshot({ path: testInfo.outputPath("02-home-new-review.png"), fullPage: true });

    calls.length = 0;
    await needsYou.getByRole("link", { name: "Open Inbox" }).click();
    await expect(page.getByTestId("list-tabs")).toBeVisible();
    await expect(
      page.getByTestId("list-tabs").getByRole("link", { name: `All ${baseline + 1}`, exact: true }),
    ).toBeVisible();
    expect(calls.filter(reviewCountRequest)).toHaveLength(0);
    await page.screenshot({ path: testInfo.outputPath("03-inbox-same-count.png"), fullPage: true });

    await page.getByRole("link", { name: "Home", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard\/local\/home/);
    // Decided by somebody else, somewhere else: it goes away here too.
    await json(await request.post(`/api/v1/change-requests/${proposal.id}/close`, { data: {} }));
    await showsEverywhere(baseline);
    await page.screenshot({ path: testInfo.outputPath("04-home-decided.png"), fullPage: true });
  } finally {
    await request.post(`/api/v1/change-requests/${proposal.id}/close`, { data: {} });
  }
});

test("Change requests refresh one snapshot per user-visible reconciliation", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const calls: string[] = [];
  page.on("request", (browserRequest) => {
    calls.push(...logicalRpcUrls(browserRequest.url(), browserRequest.postData()));
  });

  await page.goto("/dashboard/local/change-requests?changeList=review");
  await expect(page.getByTestId("list-tabs")).toBeVisible({ timeout: 45_000 });
  await expect.poll(() => calls.filter(snapshotRequest).length).toBe(1);
  expect(calls.filter(legacyInboxRequest)).toHaveLength(0);

  // A write publishes `created` plus `pending_review`; the live batching window
  // must turn that pair into one active snapshot refetch.
  calls.length = 0;
  const blog = await getBlogBase(request);
  const title = unique("Inbox request count");
  await json(
    await request.post(`/api/v1/bases/${blog.id}/change-requests`, {
      data: {
        fields: cmsPostFields({ title, body: "Request-count integration fixture." }),
        message: "Create request-count integration fixture",
        submittedBy: "e2e-agent",
        autoMerge: false,
      },
    }),
  );
  await expect.poll(() => calls.filter(snapshotRequest).length, { timeout: 15_000 }).toBe(1);
  await page.waitForTimeout(700);
  expect(calls.filter(snapshotRequest)).toHaveLength(1);

  // Metadata changes update nodes/activity only and must not touch any CR read.
  calls.length = 0;
  const nodes = flattenNodes(await json<NodeVO[]>(await request.get("/api/v1/nodes")));
  const node = nodes.find((candidate) => candidate.id);
  if (!node) throw new Error("No node available for metadata update fixture");
  await json(
    await request.patch(`/api/v1/nodes/${node.id}/metadata`, {
      data: { metadata: { e2eRequestCountAt: new Date().toISOString() } },
    }),
  );
  await page.waitForTimeout(1_000);
  expect(calls.filter((url) => snapshotRequest(url) || legacyInboxRequest(url))).toHaveLength(0);

  // A brief tab switch is ignored on purpose: focus and visibility signals with
  // no preceding absence must not touch the network.
  calls.length = 0;
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(1_000);
  expect(calls.filter((url) => snapshotRequest(url) || legacyInboxRequest(url))).toHaveLength(0);

  // Returning from a real absence fires focus and visibility signals together.
  // The workspace gate reconciles once, so the active Inbox query must issue
  // exactly one request. The gate needs the user to have been away for
  // TAB_RETURN_RECONCILE_AFTER_MS (30s), so leave, move the clock past that,
  // return in the same synchronous turn, then hand the real clock back.
  calls.length = 0;
  await page.evaluate(() => {
    const realNow = Date.now;
    window.dispatchEvent(new Event("blur"));
    Date.now = () => realNow() + 31_000;
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    Date.now = realNow;
  });
  await expect.poll(() => calls.filter(snapshotRequest).length, { timeout: 15_000 }).toBe(1);
  await page.waitForTimeout(500);
  expect(calls.filter(snapshotRequest)).toHaveLength(1);

  // The local host sits outside SPAWrapper, so its counts observer has to follow
  // Wouter's client navigation explicitly. Home may own the standalone counts
  // query; navigating back to the changes must disable it before the snapshot mounts.
  await page.getByRole("link", { exact: true, name: "Home" }).click();
  await expect(page).toHaveURL(/\/dashboard\/local\/home(\?|$)/);
  await page.waitForTimeout(1_000);
  calls.length = 0;
  await page
    .locator('[data-sidebar="sidebar"]')
    .getByRole("link", { exact: true, name: "Change requests" })
    .click();
  await expect(page.getByTestId("list-tabs")).toBeVisible();
  // "Your turn" shows no list of its own, so the tabs ask for their numbers once.
  const forReview = page.getByTestId("list-tabs").getByRole("link", { name: /^For review \d+/ });
  await expect(forReview).toBeVisible();
  expect(calls.filter(legacyInboxRequest).length).toBeLessThanOrEqual(1);
  calls.length = 0;
  await forReview.click();
  await expect.poll(() => calls.filter(snapshotRequest).length).toBe(1);
  await page.waitForTimeout(500);
  expect(calls.filter(snapshotRequest)).toHaveLength(1);
  expect(calls.filter(legacyInboxRequest)).toHaveLength(0);
});
