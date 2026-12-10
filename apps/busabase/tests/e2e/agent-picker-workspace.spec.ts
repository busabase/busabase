import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, json, test } from "./_fixtures";

const nativeOrigin = `http://127.0.0.1:${process.env.PLAYWRIGHT_ACP_FIXTURE_PORT ?? 34241}`;
type NativeState = {
  configurationRequests: Array<{ configId: string; value: string }>;
  configurations: Array<{ model: string; thinkingLevel: string | null }>;
};
const nativeState = async (): Promise<NativeState> => {
  const response = await fetch(`${nativeOrigin}/control/state`);
  expect(response.ok).toBe(true);
  return response.json();
};
const configureNative = async (rejectNext?: string) => {
  const response = await fetch(`${nativeOrigin}/control/configuration`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ rejectNext, delayMs: 1_200 }),
  });
  expect(response.ok).toBe(true);
};
const capture = async (page: Page, info: TestInfo, name: string) => {
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: false });
  await info.attach(name, { path, contentType: "image/png" });
};
const picker = (detail: Locator) => detail.getByTestId("acp-model-picker");
const modelButton = (detail: Locator) =>
  picker(detail).getByRole("button", { name: "Model", exact: true, includeHidden: true });
const composer = (detail: Locator) => detail.getByPlaceholder("Message Buda AI Agent…");

async function chooseModel(page: Page, detail: Locator, name: "Auto" | "GPT-5.6") {
  const button = modelButton(detail);
  await button.click();
  if (name === "Auto") await page.getByRole("menuitemradio", { name, exact: true }).click();
  else await page.getByRole("menuitem", { name: /GPT-5\.6, Thinking Level:/ }).click();
}

async function send(detail: Locator, text: string) {
  const input = composer(detail);
  await input.fill(text);
  await input
    .locator("xpath=ancestor::form")
    .getByRole("button", { name: "Send message", exact: true })
    .click();
  await expect(detail.locator(".is-assistant").last()).toContainText(text);
  await expect(input).toBeEnabled();
}

test("uses the same confirmed native picker in the full workspace and the actual Agent side panel", async ({
  page,
  request,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/dashboard/local/agents");
  const heading = page.getByRole("heading", { name: "Agents", exact: true });
  await expect(heading).toBeVisible();
  await heading
    .locator("xpath=ancestor::header")
    .getByRole("button", { name: "Add agent", exact: true })
    .click();
  const card = page.getByTestId("agent-catalog-card").filter({ hasText: "Buda AI Agent" });
  await card.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard\/local\/agents\/buda$/);
  const full = page.getByTestId("agent-detail-view");
  const fullModel = modelButton(full);
  await expect(composer(full)).toBeEnabled();
  await expect(fullModel).toContainText("Auto");
  await expect(full.getByRole("button", { name: "Mode", exact: true })).toBeVisible();
  await capture(page, info, "01-full-workspace-real-agent-route");

  await fullModel.click();
  await expect(page.getByText("Context window not reported", { exact: true })).toBeVisible();
  const requestsBeforeHover = (await nativeState()).configurationRequests.length;
  const gpt = page.getByRole("menuitem", { name: /GPT-5\.6, Thinking Level:/ });
  await gpt.hover();
  await expect(page.getByRole("menuitemradio", { name: "High", exact: true })).toBeVisible();
  await expect
    .poll(async () => (await nativeState()).configurationRequests.length)
    .toBe(requestsBeforeHover);
  await expect(fullModel).toContainText("Auto");
  await capture(page, info, "02-hover-reveals-levels-without-changing-native-config");
  await gpt.click();
  await expect(fullModel).toBeDisabled({ timeout: 800 });
  await expect(fullModel).toContainText("Auto");
  await expect(composer(full)).toBeDisabled();
  await expect(fullModel).toBeEnabled();
  await expect(fullModel).toContainText("GPT-5.6");
  await page.keyboard.press("Escape");
  await capture(page, info, "03-model-changes-only-after-native-ack");

  await fullModel.press("Enter");
  const currentGpt = page.getByRole("menuitem", { name: /GPT-5\.6, Thinking Level:/ });
  await currentGpt.focus();
  await currentGpt.press("ArrowRight");
  await expect(page.getByRole("menuitemradio", { name: "High", exact: true })).toBeVisible();
  await page.getByRole("menuitemradio", { name: "High", exact: true }).press("Enter");
  await expect(fullModel).toBeDisabled({ timeout: 800 });
  await expect(fullModel).toContainText("Medium");
  await expect(fullModel).toBeEnabled();
  await expect(fullModel).toContainText("High");

  await configureNative("model");
  await chooseModel(page, full, "Auto");
  await expect(fullModel).toBeDisabled({ timeout: 800 });
  await expect(fullModel).toContainText("GPT-5.6");
  await expect(fullModel).toBeEnabled();
  await expect(fullModel).toContainText("GPT-5.6");
  await expect(fullModel).toContainText("High");
  await expect(full.getByRole("alert")).toBeVisible();
  await capture(page, info, "04-rejected-model-preserves-confirmed-values");

  await configureNative();
  await chooseModel(page, full, "Auto");
  await expect(fullModel).toContainText("Auto");
  await expect(fullModel).toBeEnabled();
  await page.keyboard.press("Escape");
  await configureNative("reasoning_effort");
  await fullModel.click();
  await page.getByRole("menuitem", { name: /GPT-5\.6, Thinking Level:/ }).hover();
  await page.getByRole("menuitemradio", { name: "High", exact: true }).click();
  await expect(fullModel).toBeDisabled({ timeout: 800 });
  await expect(fullModel).toBeEnabled();
  await expect(full.getByRole("alert")).toBeVisible();
  await expect(fullModel).toContainText("GPT-5.6");
  await expect(fullModel).toContainText("Medium");
  expect((await nativeState()).configurations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ model: "gpt-5.6", thinkingLevel: "medium" }),
    ]),
  );
  await capture(page, info, "05-partial-ack-shows-returned-model-and-unchanged-level");

  await send(full, "Picker zero usage");
  await fullModel.click();
  await expect(
    page.getByText("Last reported context: 0 / 200K tokens", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Session cost: €0.00", { exact: true })).toBeVisible();
  await capture(page, info, "06-real-native-zero-context-and-eur-cost");
  await page.keyboard.press("Escape");

  const slug = `picker-workspace-${Date.now()}`;
  await json(
    await request.post("/api/v1/docs", {
      data: {
        autoMerge: true,
        slug,
        name: "Review the compact agent controls",
        body: "# Review the compact agent controls\nThe conversation stays beside this actual workspace document.\n",
      },
    }),
  );
  await page.goto(`/dashboard/local/doc/${slug}`);
  await page.getByTestId("node-agent-actions-trigger").click();
  await page
    .getByRole("menu")
    .getByRole("menuitem", { name: "Buda AI Agent", exact: true })
    .click();
  const panel = page.getByRole("region", { name: "Side panel" });
  await expect(panel).toBeVisible();
  const side = panel.getByTestId("agent-detail-view");
  await expect(composer(side)).toBeEnabled();
  await expect(picker(side)).toBeVisible();
  const sideModel = modelButton(side);
  await expect(side.getByRole("button", { name: "Mode", exact: true })).toBeVisible();
  await capture(page, info, "07-real-document-with-actual-agent-side-panel");

  await composer(side).fill("Inspect long tool");
  await composer(side)
    .locator("xpath=ancestor::form")
    .getByRole("button", { name: "Send message", exact: true })
    .click();
  const tool = side.getByTestId("acp-tool-call").last();
  const trigger = tool.getByTestId("acp-tool-call-trigger");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(tool.getByTestId("acp-tool-status")).toHaveAttribute("aria-label", "Running");
  const runningBox = await trigger.boundingBox();
  const runningStatus = await tool.getByTestId("acp-tool-status").boundingBox();
  if (!runningBox || !runningStatus) throw new Error("Native tool row must have visible bounds");
  expect(runningBox.height).toBeLessThanOrEqual(33);
  await expect(side.locator(".is-assistant").last()).toContainText("Inspect long tool");
  // Finished processes collapse intentionally. Open the actual saved process
  // before inspecting its compact tool, just as a user reviews completed work.
  const processSummary = side.getByTestId("acp-process-summary").last();
  if ((await processSummary.getAttribute("aria-expanded")) === "false")
    await processSummary.click();
  await expect(tool.getByTestId("acp-tool-status")).toHaveAttribute("aria-label", "Completed");
  const completedStatus = await tool.getByTestId("acp-tool-status").boundingBox();
  if (!completedStatus) throw new Error("Completed native status must have visible bounds");
  expect(Math.abs(completedStatus.x - runningStatus.x)).toBeLessThanOrEqual(1);
  await capture(page, info, "08-completed-long-tool-stays-one-compact-row");
  await trigger.click();
  await expect(tool.getByTestId("acp-tool-input")).toContainText("FINAL_INPUT_MARKER");
  await expect(tool.getByTestId("acp-tool-output")).toContainText("FINAL_OUTPUT_MARKER");
  await capture(page, info, "09-expanded-tool-retains-complete-native-details");
  await trigger.click();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sideModel).toBeVisible();
  await expect(composer(side)).toBeEnabled();
  const narrowSend = composer(side)
    .locator("xpath=ancestor::form")
    .getByRole("button", { name: "Send message", exact: true });
  const sendBox = await narrowSend.boundingBox();
  const modelBox = await sideModel.boundingBox();
  const modelLabelBox = await sideModel.locator("span.truncate").first().boundingBox();
  if (!sendBox || !modelBox) throw new Error("Narrow composer controls must remain visible");
  expect(sendBox.width).toBeGreaterThanOrEqual(32);
  expect(modelBox.width).toBeGreaterThanOrEqual(24);
  expect(modelLabelBox?.width).toBeGreaterThanOrEqual(24);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await sideModel.tap();
  await expect(page.getByText(/Context window not reported|Last reported context:/)).toBeVisible();
  await capture(page, info, "10-mobile-side-panel-tap-menu-and-non-overflowing-controls");
  await page.keyboard.press("Escape");
  await info.attach("controlled-native-configuration-proof", {
    body: JSON.stringify(await nativeState(), null, 2),
    contentType: "application/json",
  });
});
