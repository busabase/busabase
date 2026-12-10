import { describe, expect, it } from "vitest";
import {
  AIRAPP_PREVIEW_IFRAME_SANDBOX,
  AIRAPP_PUBLIC_IFRAME_SANDBOX,
} from "../src/domains/airapp/utils/preview-sandbox";

describe("AirApp preview iframe sandbox", () => {
  const permissions = AIRAPP_PREVIEW_IFRAME_SANDBOX.split(" ");
  const publicPermissions = AIRAPP_PUBLIC_IFRAME_SANDBOX.split(" ");

  it("allows AirApp forms to submit", () => {
    expect(permissions).toContain("allow-forms");
    expect(publicPermissions).toContain("allow-forms");
  });

  it("lets a workbench app ask before acting (window.confirm would otherwise return false)", () => {
    expect(permissions).toContain("allow-modals");
  });

  it("raises no dialogs from a public page that a third-party site may frame", () => {
    expect(publicPermissions).not.toContain("allow-modals");
  });

  it("limits the preview to the reviewed sandbox capabilities", () => {
    expect(permissions).toEqual([
      "allow-same-origin",
      "allow-scripts",
      "allow-forms",
      "allow-popups",
      "allow-popups-to-escape-sandbox",
      "allow-modals",
    ]);
    expect(publicPermissions).toEqual([
      "allow-same-origin",
      "allow-scripts",
      "allow-forms",
      "allow-popups",
      "allow-popups-to-escape-sandbox",
    ]);
  });
});
