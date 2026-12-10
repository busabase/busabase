// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { FormBrandingFooter, FormBrandingProvider } from "./form-branding";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Form attribution", () => {
  it("lets the host supply the horizontal logo while localizing a single-line attribution", () => {
    const { container } = render(
      <CoreI18nProvider locale="zh-CN">
        <FormBrandingProvider
          value={{
            href: "https://busabase.com",
            logoUrl: "/assets/logos/busabase-logo-horizontal.svg",
            darkLogoUrl: "/assets/logos/busabase-logo-horizontal-white.svg",
          }}
        >
          <FormBrandingFooter />
        </FormBrandingProvider>
      </CoreI18nProvider>,
    );
    const link = screen.getByRole("link", { name: "由 Busabase 提供技术支持" });
    expect(link.className).toContain("whitespace-nowrap");
    expect(container.querySelectorAll("img")).toHaveLength(2);
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "/assets/logos/busabase-logo-horizontal.svg",
    );
    expect(link.textContent).not.toContain("Busabase");
  });

  it("releases the reserved footer while a touch keyboard reduces the visual viewport", () => {
    const viewport = new EventTarget() as EventTarget & { height: number };
    viewport.height = 800;
    vi.stubGlobal("visualViewport", viewport);
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    render(
      <CoreI18nProvider locale="en">
        <input aria-label="Your name" />
        <FormBrandingProvider value={{ href: "https://busabase.com", logoUrl: "/logo.svg" }}>
          <FormBrandingFooter />
        </FormBrandingProvider>
      </CoreI18nProvider>,
    );
    expect(screen.getByRole("link", { name: "Powered by Busabase" })).not.toBeNull();
    act(() => {
      screen.getByRole("textbox").focus();
      viewport.height = 450;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(screen.queryByRole("link")).toBeNull();
    act(() => {
      viewport.height = 800;
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(screen.getByRole("link", { name: "Powered by Busabase" })).not.toBeNull();
  });

  it("does not assume a Cloud logo URL in an unconfigured host", () => {
    render(
      <CoreI18nProvider locale="en">
        <FormBrandingFooter />
      </CoreI18nProvider>,
    );
    expect(screen.queryByRole("contentinfo")).toBeNull();
  });
});
