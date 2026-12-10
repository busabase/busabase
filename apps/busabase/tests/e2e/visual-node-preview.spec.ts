import type { Locator } from "@playwright/test";
import { expect, type Page, test } from "./_fixtures";

const WHITEBOARD_PATH = "/dashboard/local/whiteboard/product-launch-whiteboard?demo=node-types";
const WORKFLOW_PATH = "/dashboard/local/workflow/lead-intake-workflow?demo=node-types";

const sidePanel = (page: Page) => page.getByRole("region", { name: "Side panel" });
const mainSurface = (page: Page, type: "whiteboard" | "workflow") =>
  page.locator(`[data-dashboard-active-view] [data-visual-node-preview="${type}"]`);
const sideSurface = (page: Page, type: "whiteboard" | "workflow") =>
  sidePanel(page).locator(`[data-visual-node-preview="${type}"]`);

async function clickWithWorkflowPrompt(
  page: Page,
  target: Locator,
  accept: boolean,
  screenshot?: string,
  description?: string,
) {
  await target.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Workflow has unsaved changes");
  if (description) await expect(dialog).toContainText(description);
  const confirm = dialog.getByRole("button", { name: "Confirm" });
  const colors = await confirm.evaluate((button) => {
    const probe = document.createElement("span");
    probe.style.backgroundColor = "var(--primary)";
    button.appendChild(probe);
    const result = [
      getComputedStyle(button).backgroundColor,
      getComputedStyle(probe).backgroundColor,
    ];
    probe.remove();
    return result;
  });
  expect(colors[0]).toBe(colors[1]);
  if (screenshot) await page.screenshot({ path: screenshot });
  await dialog.getByRole("button", { name: accept ? "Confirm" : "Cancel" }).click();
  await expect(dialog).toBeHidden();
}

const expectFullscreenCoverage = async (page: Page, surface: Locator) => {
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  expect(await surface.boundingBox()).toEqual({
    x: 0,
    y: 0,
    width: viewport?.width,
    height: viewport?.height,
  });
  expect(
    await surface.evaluate((element) => {
      const points = [
        [1, 1],
        [window.innerWidth - 2, 1],
        [1, window.innerHeight - 2],
        [window.innerWidth - 2, window.innerHeight - 2],
      ];
      return points.every(([x, y]) => {
        const top = document.elementFromPoint(x, y);
        return Boolean(top && element.contains(top));
      });
    }),
  ).toBe(true);
};

test("Whiteboard keeps one editable canvas through main and pinned fullscreen", async ({
  page,
}, testInfo) => {
  await page.goto(WHITEBOARD_PATH);
  await expect(page.locator("[data-topbar-current-item]")).toHaveText("Product Launch Whiteboard");
  const surface = mainSurface(page, "whiteboard");
  const canvas = surface.locator("[data-whiteboard-canvas]");
  const editor = canvas.locator(".excalidraw");
  await expect(editor).toBeVisible();
  await expect(canvas).toHaveAttribute("data-read-only", "false");
  await editor.evaluate((element) => element.setAttribute("data-e2e-identity", "main-whiteboard"));

  const inlineShot = testInfo.outputPath("whiteboard-main-preview.png");
  await page.screenshot({ path: inlineShot });
  await testInfo.attach("Whiteboard main preview", { path: inlineShot, contentType: "image/png" });

  await page.getByRole("button", { name: "Enter fullscreen" }).click();
  await expect(surface).toHaveAttribute("data-preview-fullscreen", "true");
  await expectFullscreenCoverage(page, surface);
  await expect(canvas.locator(".excalidraw")).toHaveAttribute(
    "data-e2e-identity",
    "main-whiteboard",
  );
  expect(new URL(page.url()).searchParams.get("demo")).toBe("node-types");
  expect(new URL(page.url()).searchParams.get("fullscreen")).toBe("1");
  const fullscreenShot = testInfo.outputPath("whiteboard-main-fullscreen.png");
  await page.screenshot({ path: fullscreenShot });
  await testInfo.attach("Whiteboard main fullscreen", {
    path: fullscreenShot,
    contentType: "image/png",
  });

  await surface.getByRole("button", { name: "Exit fullscreen" }).click();
  await expect(surface).toHaveAttribute("data-preview-fullscreen", "false");
  await expect(canvas.locator(".excalidraw")).toHaveAttribute(
    "data-e2e-identity",
    "main-whiteboard",
  );
  expect(new URL(page.url()).searchParams.get("fullscreen")).toBeNull();

  await page.getByRole("button", { name: "Pin to side panel" }).click();
  const panel = sidePanel(page);
  const pinnedSurface = sideSurface(page, "whiteboard");
  const pinnedCanvas = pinnedSurface.locator("[data-whiteboard-canvas]");
  await expect(panel).toBeVisible();
  await expect(pinnedCanvas.locator(".excalidraw")).toBeVisible();
  await expect(pinnedCanvas).toHaveAttribute("data-read-only", "true");
  await pinnedCanvas
    .locator(".excalidraw")
    .evaluate((element) => element.setAttribute("data-e2e-identity", "pinned-whiteboard"));

  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard\/local\/home\?demo=node-types$/);
  await expect(pinnedCanvas.locator(".excalidraw")).toHaveAttribute(
    "data-e2e-identity",
    "pinned-whiteboard",
  );
  const pinnedShot = testInfo.outputPath("whiteboard-pinned-after-navigation.png");
  await page.screenshot({ path: pinnedShot });
  await testInfo.attach("Pinned Whiteboard after navigation", {
    path: pinnedShot,
    contentType: "image/png",
  });

  await panel.getByRole("button", { name: "Enter fullscreen" }).click();
  await expect(pinnedSurface).toHaveAttribute("data-preview-fullscreen", "true");
  await expectFullscreenCoverage(page, pinnedSurface);
  await expect(pinnedCanvas.locator(".excalidraw")).toHaveAttribute(
    "data-e2e-identity",
    "pinned-whiteboard",
  );
  expect(new URL(page.url()).searchParams.get("fullscreen")).toBeNull();
  const pinnedFullscreenShot = testInfo.outputPath("whiteboard-pinned-fullscreen.png");
  await page.screenshot({ path: pinnedFullscreenShot });
  await testInfo.attach("Pinned Whiteboard fullscreen", {
    path: pinnedFullscreenShot,
    contentType: "image/png",
  });
  await pinnedSurface.getByRole("button", { name: "Exit fullscreen" }).click();
  await expect(pinnedSurface).toHaveAttribute("data-preview-fullscreen", "false");
});

test("Workflow adds steps from the toolbar without canvas add buttons", async ({ page }) => {
  await page.goto(WORKFLOW_PATH);
  const surface = mainSurface(page, "workflow");
  const nodes = surface.locator(".react-flow__node");
  await expect(nodes.first()).toBeVisible();
  const count = await nodes.count();
  await expect(surface.locator("[data-workflow-inline-add]")).toHaveCount(0);
  await page.getByRole("button", { name: "Add step", exact: true }).click();
  await expect(nodes).toHaveCount(count + 1);
});

test("Workflow configuration panel can be resized", async ({ page }) => {
  await page.goto(WORKFLOW_PATH);
  const resize = mainSurface(page, "workflow").locator("[data-workflow-panel-resize]");
  await expect(resize).toBeVisible();
  const initial = Number(await resize.getAttribute("aria-valuenow"));
  await resize.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(resize).toHaveAttribute("aria-valuenow", String(initial + 20));
});

test("Workflow confirms deletion and leaves it unsaved until requested", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => window.localStorage.setItem("busabaseLocale", "zh-CN"));
  await page.goto(`${WORKFLOW_PATH}&lang=zh-CN`);
  const surface = mainSurface(page, "workflow");
  const node = surface.locator('.react-flow__node[data-id="score"]');
  await node.click();
  await node.focus();
  await page.keyboard.press("Delete");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("删除节点时会同时删除其连接，确定要删除吗？");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(node).toBeVisible();
  const remove = page.getByRole("button", { name: "删除所选项" });
  await remove.click();
  await expect(dialog).toContainText("删除节点时会同时删除其连接，确定要删除吗？");
  const screenshot = testInfo.outputPath("workflow-delete-confirmation.png");
  await page.screenshot({ path: screenshot });
  await testInfo.attach("删除步骤确认", { path: screenshot, contentType: "image/png" });
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(node).toBeVisible();
  await remove.click();
  await dialog.getByRole("button", { name: "确定" }).click();
  await expect(node).toHaveCount(0);
  await expect(page.getByText("有未保存更改", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "保存", exact: true })).toBeEnabled();
});

test("Keyboard deletion follows the selected canvas node", async ({ page }, testInfo) => {
  await page.goto(WORKFLOW_PATH);
  const surface = mainSurface(page, "workflow");
  const first = surface.locator('.react-flow__node[data-id="enrich"]');
  const second = surface.locator('.react-flow__node[data-id="score"]');
  await first.click();
  await expect(surface.getByLabel("Label", { exact: true })).toHaveValue("Enrich company");
  await second.focus();
  await page.keyboard.press("Enter");
  await expect(surface.getByLabel("Label", { exact: true })).toHaveValue("Score fit");
  await page.getByRole("button", { name: "Delete selected" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("keyboard-delete-confirm.png") });
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(second).toHaveCount(0);
  await expect(first).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("keyboard-delete-result.png") });
});

test("Leaving an unsaved workflow warns that changes will be discarded", async ({
  page,
}, testInfo) => {
  await page.goto(WORKFLOW_PATH);
  const surface = mainSurface(page, "workflow");
  await surface.getByLabel("Label", { exact: true }).fill("Unsaved draft");
  await page.locator('a[href*="/whiteboard/product-launch-whiteboard"]').first().click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("This workflow has unsaved changes. Leave and discard them?");
  await page.screenshot({ path: testInfo.outputPath("discard-draft-warning.png") });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(surface.getByLabel("Label", { exact: true })).toHaveValue("Unsaved draft");
});

test("Workflow uses connection-specific deletion copy", async ({ page }) => {
  await page.goto(WORKFLOW_PATH);
  const surface = mainSurface(page, "workflow");
  const edge = surface.locator(".react-flow__edge").first();
  await expect(edge).toHaveCount(1);
  await edge.locator(".react-flow__edge-interaction").dispatchEvent("click");
  await page.getByRole("button", { name: "Delete selected" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Delete this connection?");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(edge).toHaveCount(1);
});

test("Workflow switches steps and opens Runs without an unsaved prompt", async ({
  page,
}, testInfo) => {
  await page.goto(WORKFLOW_PATH);
  const surface = mainSurface(page, "workflow");
  const enrich = surface.locator('.react-flow__node[data-id="enrich"]');
  const score = surface.locator('.react-flow__node[data-id="score"]');
  const label = surface.getByLabel("Label", { exact: true });
  const run = page.getByRole("button", { name: "Run workflow" });
  const runs = surface.getByRole("tab", { name: "Runs" });

  await run.click();
  await expect(runs).toHaveAttribute("aria-selected", "true");
  await surface.getByRole("tab", { name: "Configure" }).click();
  await enrich.click();
  await label.fill("Enrichment draft");

  await score.click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(label).toHaveValue("Score fit");
  await enrich.click();
  await expect(label).toHaveValue("Enrichment draft");

  await run.click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(runs).toHaveAttribute("aria-selected", "true");
  await expect(surface.locator("[data-workflow-run-start]")).toBeDisabled();
  const screenshot = testInfo.outputPath("workflow-unsaved-runs.png");
  await page.screenshot({ path: screenshot });
  await testInfo.attach("Running is blocked until the draft is saved", {
    path: screenshot,
    contentType: "image/png",
  });
});

test("Workflow unsaved confirmation uses the requested Chinese copy", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => window.localStorage.setItem("busabaseLocale", "zh-CN"));
  await page.goto(`${WORKFLOW_PATH}&lang=zh-CN`);
  const surface = mainSurface(page, "workflow");
  await surface.locator('.react-flow__node[data-id="enrich"]').click();
  await surface.getByLabel("名称", { exact: true }).fill("草稿");
  await page.locator('a[href*="/whiteboard/product-launch-whiteboard"]').first().click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("heading", { name: "当前流程尚未保存" })).toBeVisible();
  await expect(dialog).toContainText("当前流程有未保存的更改。确定离开并放弃这些更改吗？");
  await expect(dialog.getByRole("button", { name: "确定" })).toBeVisible();
  const screenshot = testInfo.outputPath("workflow-unsaved-dialog-zh.png");
  await page.screenshot({ path: screenshot });
  await testInfo.attach("未保存的流程确认弹窗", { path: screenshot, contentType: "image/png" });
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(surface.getByLabel("名称", { exact: true })).toHaveValue("草稿");
  await page.getByRole("button", { name: "运行工作流" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(surface.locator("[data-workflow-run-start]")).toBeDisabled();
});

test("Workflow protects unsaved edits from reload and history navigation", async ({
  page,
}, testInfo) => {
  await page.goto(WHITEBOARD_PATH);
  await page.getByRole("link", { name: /Lead Intake Workflow/ }).click();
  const label = mainSurface(page, "workflow").getByLabel("Label", { exact: true });
  await label.fill("Draft");
  expect(
    await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }),
  ).toBe(true);
  const reloadDialog = page.waitForEvent("dialog");
  const reload = page.evaluate(() => location.reload());
  const prompt = await reloadDialog;
  expect(prompt.type()).toBe("beforeunload");
  await prompt.dismiss();
  await reload;
  await expect(label).toHaveValue("Draft");
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/workflow\/lead-intake-workflow/);
  await expect(label).toHaveValue("Draft");
  await page.screenshot({ path: testInfo.outputPath("history-cancel-preserves-draft.png") });
  page.once("dialog", (dialog) => dialog.accept());
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/whiteboard\/product-launch-whiteboard/);
});

test("Workflow protects unsaved edits during forward navigation", async ({ page }) => {
  await page.goto(WHITEBOARD_PATH);
  await page.getByRole("link", { name: /Lead Intake Workflow/ }).click();
  await page.locator('a[href*="/whiteboard/product-launch-whiteboard"]').first().click();
  await expect(page).toHaveURL(/\/whiteboard\/product-launch-whiteboard/);
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/workflow\/lead-intake-workflow/);
  const label = mainSurface(page, "workflow").getByLabel("Label", { exact: true });
  await label.fill("Forward draft");
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.evaluate(() => {
    if (!window.navigation) throw new Error("Navigation API unavailable");
    return window.navigation.forward().finished?.catch(() => undefined);
  });
  await expect(page).toHaveURL(/\/workflow\/lead-intake-workflow/);
  await expect(label).toHaveValue("Forward draft");
  page.once("dialog", (dialog) => dialog.accept());
  await page.evaluate(() => {
    if (!window.navigation) throw new Error("Navigation API unavailable");
    return window.navigation.forward().finished?.catch(() => undefined);
  });
  await expect(page).toHaveURL(/\/whiteboard\/product-launch-whiteboard/);
});

test("Workflow preserves unsaved selection while fullscreen focuses the canvas", async ({
  page,
}, testInfo) => {
  await page.goto(WORKFLOW_PATH);
  await expect(page.locator("[data-topbar-current-item]")).toHaveText("Lead Intake Workflow");
  const surface = mainSurface(page, "workflow");
  const canvas = surface.locator("[data-workflow-canvas]");
  const flow = canvas.locator(".react-flow");
  await expect(flow).toBeVisible();
  await expect(canvas).toHaveAttribute("data-read-only", "false");
  await flow.evaluate((element) => element.setAttribute("data-e2e-identity", "main-workflow"));

  await page.locator(".react-flow__node").filter({ hasText: "Enrich company" }).click();
  const labelInput = page.getByLabel("Label");
  await expect(labelInput).toHaveValue("Enrich company");
  await labelInput.fill("Enrich company draft");
  await expect(labelInput).toHaveValue("Enrich company draft");

  await page.getByRole("button", { name: "Enter fullscreen" }).click();
  await expect(surface).toHaveAttribute("data-preview-fullscreen", "true");
  await expectFullscreenCoverage(page, surface);
  await expect(surface.locator("[data-workflow-configuration]")).toBeHidden();
  await expect(flow).toHaveAttribute("data-e2e-identity", "main-workflow");
  const fullscreenShot = testInfo.outputPath("workflow-main-fullscreen.png");
  await page.screenshot({ path: fullscreenShot });
  await testInfo.attach("Workflow canvas fullscreen", {
    path: fullscreenShot,
    contentType: "image/png",
  });

  await surface.getByRole("button", { name: "Exit fullscreen" }).click();
  await expect(surface).toHaveAttribute("data-preview-fullscreen", "false");
  await expect(surface.locator("[data-workflow-configuration]")).toBeVisible();
  await expect(labelInput).toHaveValue("Enrich company draft");
  await expect(flow).toHaveAttribute("data-e2e-identity", "main-workflow");

  await page.getByRole("button", { name: "Pin to side panel" }).click();
  const panel = sidePanel(page);
  const pinnedSurface = sideSurface(page, "workflow");
  const pinnedCanvas = pinnedSurface.locator("[data-workflow-canvas]");
  const pinnedFlow = pinnedCanvas.locator(".react-flow");
  await expect(pinnedFlow).toBeVisible();
  await expect(pinnedCanvas).toHaveAttribute("data-read-only", "true");
  await pinnedFlow.evaluate((element) =>
    element.setAttribute("data-e2e-identity", "pinned-workflow"),
  );
  const splitViewportTransform = await pinnedFlow
    .locator(".react-flow__viewport")
    .getAttribute("style");

  const whiteboard = page.getByRole("link", { name: /Product Launch Whiteboard/ });
  await clickWithWorkflowPrompt(page, whiteboard, false);
  await expect(labelInput).toHaveValue("Enrich company draft");
  await clickWithWorkflowPrompt(page, whiteboard, true);
  await expect(page).toHaveURL(/\/whiteboard\/product-launch-whiteboard\?demo=node-types$/);
  await expect(pinnedFlow).toHaveAttribute("data-e2e-identity", "pinned-workflow");
  await panel.getByRole("button", { name: "Enter fullscreen" }).click();
  await expect(pinnedSurface).toHaveAttribute("data-preview-fullscreen", "true");
  await expectFullscreenCoverage(page, pinnedSurface);
  await expect(pinnedFlow).toHaveAttribute("data-e2e-identity", "pinned-workflow");
  expect(new URL(page.url()).searchParams.get("fullscreen")).toBeNull();
  const nodeSpan = await pinnedFlow.locator(".react-flow__node").evaluateAll((elements) => {
    const boxes = elements.map((element) => element.getBoundingClientRect());
    return Math.max(...boxes.map((box) => box.right)) - Math.min(...boxes.map((box) => box.left));
  });
  expect(nodeSpan).toBeGreaterThan(500);
  const pinnedFullscreenShot = testInfo.outputPath("workflow-pinned-fullscreen.png");
  await page.screenshot({ path: pinnedFullscreenShot });
  await testInfo.attach("Pinned Workflow fullscreen", {
    path: pinnedFullscreenShot,
    contentType: "image/png",
  });
  await pinnedSurface.getByRole("button", { name: "Exit fullscreen" }).click();
  await expect(pinnedSurface).toHaveAttribute("data-preview-fullscreen", "false");
  await expect
    .poll(() => pinnedFlow.locator(".react-flow__viewport").getAttribute("style"))
    .toBe(splitViewportTransform);
});

test.describe("mobile", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const [type, path, heading] of [
    ["whiteboard", WHITEBOARD_PATH, "Product Launch Whiteboard"],
    ["workflow", WORKFLOW_PATH, "Lead Intake Workflow"],
  ] as const) {
    test(`${heading} actions and fullscreen stay inside the viewport`, async ({
      page,
    }, testInfo) => {
      await page.goto(path);
      await expect(page.locator("[data-topbar-current-item]")).toHaveText(heading);
      // Whiteboard/Workflow no longer draw an in-page header at all — identity
      // moved into the topbar, which is the only chrome left to fit.
      const topbar = page.locator("[data-dashboard-topbar]");
      for (const region of [topbar]) {
        const metrics = await region.evaluate((element) => ({
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          rect: element.getBoundingClientRect().toJSON(),
        }));
        expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
        expect(metrics.rect.left).toBeGreaterThanOrEqual(0);
        expect(metrics.rect.right).toBeLessThanOrEqual(390);
      }

      const inlineShot = testInfo.outputPath(`${type}-mobile-preview.png`);
      await page.screenshot({ path: inlineShot });
      await testInfo.attach(`${heading} on mobile`, {
        path: inlineShot,
        contentType: "image/png",
      });

      // On a phone, fullscreen lives in the topbar's "•••" menu so the node's
      // name keeps its room; the topbar button is desktop-only.
      const surface = mainSurface(page, type);
      await expect(topbar.getByRole("button", { name: "Enter fullscreen" })).toBeHidden();
      await topbar.getByRole("button", { name: "More actions" }).last().click();
      await page.getByRole("menuitem", { name: "Enter fullscreen" }).click();
      await expect(surface).toHaveAttribute("data-preview-fullscreen", "true");
      await expectFullscreenCoverage(page, surface);
      await surface.getByRole("button", { name: "Exit fullscreen" }).click();
      await expect(surface).toHaveAttribute("data-preview-fullscreen", "false");
    });
  }
});
