import { describe, expect, it } from "vitest";
import { withDeviceViewport } from "./html-viewport";

const META = '<meta name="viewport" content="width=device-width,initial-scale=1">';

describe("withDeviceViewport", () => {
  it("adds the device viewport inside an existing head", () => {
    expect(
      withDeviceViewport('<!doctype html><html><head lang="zh"><style>p{}</style></head></html>'),
    ).toBe(`<!doctype html><html><head lang="zh">${META}<style>p{}</style></head></html>`);
  });

  it("adds it after the doctype when the page has no head", () => {
    expect(withDeviceViewport("<!DOCTYPE html><body>hi</body>")).toBe(
      `<!DOCTYPE html>${META}<body>hi</body>`,
    );
    expect(withDeviceViewport("<html><body>hi</body></html>")).toBe(
      `${META}<html><body>hi</body></html>`,
    );
  });

  it("keeps a page's own viewport", () => {
    const page = '<html><head><meta name="viewport" content="width=600"></head></html>';
    expect(withDeviceViewport(page)).toBe(page);
  });

  it("does not mistake a header element for the head", () => {
    expect(withDeviceViewport("<html><header>x</header></html>")).toBe(
      `${META}<html><header>x</header></html>`,
    );
  });
});
