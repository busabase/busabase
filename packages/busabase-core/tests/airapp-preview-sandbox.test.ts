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

  it("lets a workbench app save the file its export button makes", () => {
    expect(permissions).toContain("allow-downloads");
  });

  it("saves no files from a public page a stranger opened", () => {
    expect(publicPermissions).not.toContain("allow-downloads");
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
      "allow-downloads",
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
