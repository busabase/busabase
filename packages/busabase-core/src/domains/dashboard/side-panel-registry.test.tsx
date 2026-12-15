import { expect, it, vi } from "vitest";

it("keeps registered renderers available after a module reload", async () => {
  const first = await import("./side-panel-registry");
  const renderer = () => null;
  first.registerSidePanelTab("reload-test", renderer);
  vi.resetModules();
  const reloaded = await import("./side-panel-registry");
  expect(reloaded.getSidePanelTab("reload-test")).toBe(renderer);
});
