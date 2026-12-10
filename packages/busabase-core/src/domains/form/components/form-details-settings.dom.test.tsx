// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { FormVO } from "busabase-contract/types";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { coreMessagesByLocale } from "../../../i18n/catalog";
import { FormDetailsSettings } from "./form-details-settings";

const form = {
  nodeId: "form-node",
  name: "Intake",
  description: "Tell us what you need.",
} as FormVO;

const makeOrpc = (update: ReturnType<typeof vi.fn>) =>
  ({
    forms: { update: { mutationOptions: () => ({ mutationFn: update }) } },
  }) as unknown as BusabaseQueryUtils;

function Providers({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <CoreI18nProvider locale="en">{children}</CoreI18nProvider>
    </QueryClientProvider>
  );
}

afterEach(cleanup);

describe("Form title and description settings", () => {
  it("saves only the existing name and description, prevents blank titles, and refreshes the form", async () => {
    const update = vi.fn(async () => ({}));
    const onSaved = vi.fn(async () => ({}));
    render(
      <Providers>
        <FormDetailsSettings form={form} onSaved={onSaved} orpc={makeOrpc(update)} />
      </Providers>,
    );
    const save = screen.getByRole("button", {
      name: "Save title and description",
    }) as HTMLButtonElement;
    const name = screen.getByRole("textbox", { name: "Form title" });
    expect(save.disabled).toBe(true);
    fireEvent.change(name, { target: { value: " " } });
    expect(save.disabled).toBe(true);
    fireEvent.change(name, { target: { value: " Event registration " } });
    fireEvent.change(screen.getByRole("textbox", { name: "Form description (optional)" }), {
      target: { value: "" },
    });
    fireEvent.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(update).toHaveBeenCalledWith(
      { nodeId: "form-node", name: "Event registration", description: "" },
      expect.anything(),
    );
  });

  it("keeps the draft when saving fails and allows retry", async () => {
    const update = vi
      .fn()
      .mockRejectedValueOnce(new Error("Network unavailable"))
      .mockResolvedValue({});
    render(
      <Providers>
        <FormDetailsSettings form={form} onSaved={async () => ({})} orpc={makeOrpc(update)} />
      </Providers>,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Form title" }), {
      target: { value: "New title" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save title and description" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Network unavailable");
    expect((screen.getByRole("textbox", { name: "Form title" }) as HTMLInputElement).value).toBe(
      "New title",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save title and description" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  });

  it("offers a read retry after a successful save without resubmitting the update", async () => {
    const update = vi.fn(async () => ({}));
    const onSaved = vi
      .fn()
      .mockRejectedValueOnce(new Error("Refresh failed"))
      .mockResolvedValue({});
    render(
      <Providers>
        <FormDetailsSettings form={form} onSaved={onSaved} orpc={makeOrpc(update)} />
      </Providers>,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Form title" }), {
      target: { value: "New title" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save title and description" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Refresh failed");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
    expect(update).toHaveBeenCalledOnce();
  });

  it("has respondent detail and settings labels in every supported locale", () => {
    for (const messages of Object.values(coreMessagesByLocale)) {
      for (const key of [
        "tabSettings",
        "title",
        "description",
        "detailsHint",
        "saveDetails",
        "detailsSaveFailed",
      ] as const) {
        expect(messages.form[key].trim()).not.toBe("");
      }
    }
  });
});
