import { type APIRequestContext, expect, type Locator } from "@playwright/test";

// Only the local relay can reproduce a legacy empty object after confirming the one-byte fixture.
// Each PUT has its own expected length, including the second zero-byte write.
export async function emptyPreviewFixture(request: APIRequestContext, uploadUrl: string) {
  const url = new URL(uploadUrl, "http://localhost");
  url.searchParams.set("contentLength", "0");
  const response = await request.put(url.pathname + url.search, { data: Buffer.alloc(0) });
  expect(response.ok(), await response.text()).toBe(true);
}

export async function selectPreviewFile(dialog: Locator, name: string) {
  const open = dialog.getByRole("button", { name: "Open side panel", exact: true });
  if (await open.isVisible()) await open.click();
  const list = dialog.page().getByTestId(/^attachment-preview-(panel|drawer)$/);
  await list.getByRole("button", { name, exact: true }).click();
  await expect(dialog.getByRole("heading", { name, exact: true })).toBeVisible();
}
