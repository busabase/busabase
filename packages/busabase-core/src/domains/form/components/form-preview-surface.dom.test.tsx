// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { FormVO } from "busabase-contract/types";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { FormPreviewSurface } from "./form-preview-surface";

const form: FormVO = {
  id: "form-surface",
  nodeId: "form-node",
  spaceId: "space-1",
  targetBaseId: "base-1",
  name: "Workshop registration",
  description: "Tell us who is joining.",
  bindings: [],
  boundFields: [],
  page: {},
  share: { isPublic: true, anonymousSubmit: true },
  submissionCount: 0,
  status: "active",
  createdBy: "organizer",
  createdAt: "2026-12-09T00:00:00.000Z",
  updatedAt: "2026-12-09T00:00:00.000Z",
};

const showPreview = (overrides: Partial<ComponentProps<typeof FormPreviewSurface>> = {}) =>
  render(
    <CoreI18nProvider locale="en">
      <FormPreviewSurface
        atLimit={false}
        form={form}
        fullscreenState={{ fullscreen: false, setFullscreen: vi.fn() }}
        onSubmit={vi.fn()}
        onSubmitAnother={vi.fn()}
        onUploadAttachment={vi.fn()}
        openedBeforeLimit={false}
        orpc={{} as BusabaseQueryUtils}
        responseGeneration={0}
        setValues={vi.fn()}
        showBranding={false}
        submit={{
          error: null,
          isError: false,
          isPending: false,
          isSuccess: false,
        }}
        values={{}}
        {...overrides}
      />
    </CoreI18nProvider>,
  );

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove("dark");
});

describe("Form preview surfaces", () => {
  it.each(["light", "dark"])(
    "keeps the default response card distinct from its canvas in %s mode",
    (theme) => {
      document.documentElement.classList.toggle("dark", theme === "dark");
      const { container } = showPreview();
      const body = container.querySelector("[data-preview-fullscreen-body]");
      const card = screen.getByRole("heading", { name: form.name }).closest("section");

      // The real browser check resolves these host tokens; this regression
      // prevents restoring a translucent canvas that converges on the card.
      expect(body?.classList.contains("bg-muted")).toBe(true);
      expect(body?.classList.contains("dark:bg-background")).toBe(true);
      expect(body?.classList.contains("bg-muted/35")).toBe(false);
      expect(card?.classList.contains("bg-card")).toBe(true);
      expect(card?.classList.contains("dark:bg-secondary")).toBe(true);
      expect(card?.classList.contains("border-border")).toBe(true);
      expect(screen.getByRole("button", { name: "Submit" })).not.toBeNull();
    },
  );

  it.each([
    { label: "closed", props: { atLimit: true } },
    { label: "sign-in", props: { requiresSignIn: true, onSignIn: vi.fn() } },
  ])("keeps the $label panel on the same elevated card", ({ props }) => {
    showPreview(props);
    const card = screen.getByRole("heading", { name: form.name }).closest("section");
    expect(card?.classList.contains("bg-card")).toBe(true);
    expect(card?.classList.contains("dark:bg-secondary")).toBe(true);
    expect(card?.classList.contains("border-border")).toBe(true);
    expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
  });

  it("keeps an authored page in charge of its own background and layout", () => {
    const { container } = showPreview({
      form: { ...form, page: { code: "<main>Author's page</main>" } },
    });
    const body = container.querySelector("[data-preview-fullscreen-body]");
    const frame = screen.getByTitle("Form");

    expect(body?.classList.contains("bg-background")).toBe(true);
    expect(body?.classList.contains("bg-muted")).toBe(false);
    expect(body?.classList.contains("dark:bg-background")).toBe(false);
    expect(frame.closest(".max-w-4xl")).toBeNull();
    expect(frame.parentElement?.closest(".bg-card")).toBeNull();
    expect(frame.getAttribute("srcdoc")).toContain("Author's page");
  });

  it("uses the dark semantic text token for a submission error", () => {
    showPreview({
      submit: {
        error: new Error("Try submitting again."),
        isError: true,
        isPending: false,
        isSuccess: false,
      },
    });
    expect(screen.getByRole("alert").classList.contains("dark:text-rejected-soft")).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe("Try submitting again.");
  });

  it("uses the dark semantic text token for an unavailable configuration", () => {
    showPreview({
      form: { ...form, configurationIssues: ["required_whiteboard"] },
    });
    expect(screen.getByRole("alert").classList.contains("dark:text-rejected-soft")).toBe(true);
    expect((screen.getByRole("button", { name: "Submit" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
