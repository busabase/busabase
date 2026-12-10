// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { BaseVO } from "busabase-contract/types";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { FormBaseBindingPicker, type FormBindingDraft } from "./form-base-binding-picker";
import { FormSetupDialog } from "./form-setup-dialog";

const bases = [
  {
    id: "base-whiteboard",
    name: "Requires whiteboard",
    fields: [
      { id: "title-1", slug: "title", name: "Title", type: "text", required: true },
      { id: "drawing-1", slug: "drawing", name: "Drawing", type: "whiteboard", required: true },
    ],
  },
  {
    id: "base-supported",
    name: "Supported Base",
    fields: [{ id: "title-2", slug: "title", name: "Title", type: "text", required: true }],
  },
] as BaseVO[];

const makeOrpc = (create = vi.fn(async () => ({}))) =>
  ({
    bases: {
      list: {
        queryOptions: () => ({
          queryKey: ["bases"],
          queryFn: async () => bases,
        }),
      },
    },
    forms: {
      create: { mutationOptions: () => ({ mutationFn: create }) },
      getByNode: { key: () => ["forms", "node-1"] },
    },
  }) as unknown as BusabaseQueryUtils;

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

afterEach(cleanup);

describe("Form setup configuration support", () => {
  it("blocks saving a required whiteboard Base and recovers after choosing a supported Base", async () => {
    const create = vi.fn(async () => ({}));
    const onCreated = vi.fn();
    render(
      <QueryClientProvider client={client()}>
        <CoreI18nProvider locale="en">
          <FormSetupDialog
            nodeId="node-1"
            nodeName="Intake"
            nodeDescription="Tell us what you need."
            onCreated={onCreated}
            onOpenChange={() => {}}
            open
            orpc={makeOrpc(create)}
          />
        </CoreI18nProvider>
      </QueryClientProvider>,
    );
    const save = screen.getByRole("button", { name: /^Save form$/ });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    const picker = await screen.findByRole("combobox");
    fireEvent.change(picker, { target: { value: "base-whiteboard" } });
    expect((await screen.findByRole("alert")).textContent).toContain(
      "make the whiteboard optional",
    );
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(save);
    expect(create).not.toHaveBeenCalled();
    expect(screen.queryByRole("checkbox", { name: /Drawing/ })).toBeNull();

    fireEvent.change(picker, { target: { value: "base-supported" } });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(create).toHaveBeenCalledWith(
      {
        nodeId: "node-1",
        name: "Intake",
        description: "Tell us what you need.",
        targetBaseId: "base-supported",
        bindings: [{ inputName: "title", fieldSlug: "title" }],
      },
      expect.anything(),
    );
  });

  it("saves the respondent title and description and refuses a blank title", async () => {
    const create = vi.fn(async () => ({}));
    render(
      <QueryClientProvider client={client()}>
        <CoreI18nProvider locale="en">
          <FormSetupDialog
            nodeId="node-1"
            nodeName="Intake"
            onOpenChange={() => {}}
            open
            orpc={makeOrpc(create)}
          />
        </CoreI18nProvider>
      </QueryClientProvider>,
    );
    fireEvent.change(await screen.findByRole("combobox"), {
      target: { value: "base-supported" },
    });
    const name = screen.getByRole("textbox", { name: "Form title" });
    const save = screen.getByRole("button", { name: "Save form" }) as HTMLButtonElement;
    fireEvent.change(name, { target: { value: "  " } });
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(create).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: " Event registration " } });
    fireEvent.change(screen.getByRole("textbox", { name: "Form description (optional)" }), {
      target: { value: "Choose a session." },
    });
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Event registration",
          description: "Choose a session.",
        }),
        expect.anything(),
      ),
    );
  });

  it("reports a legacy whiteboard binding as invalid and clears it when the Base changes", async () => {
    const onValidityChange = vi.fn();
    function PickerHarness() {
      const [draft, setDraft] = useState<FormBindingDraft>({
        targetBaseId: "base-whiteboard",
        fieldSlugs: ["drawing"],
      });
      return (
        <FormBaseBindingPicker
          onChange={setDraft}
          onValidityChange={onValidityChange}
          orpc={makeOrpc()}
          value={draft}
        />
      );
    }
    render(
      <QueryClientProvider client={client()}>
        <CoreI18nProvider locale="en">
          <PickerHarness />
        </CoreI18nProvider>
      </QueryClientProvider>,
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "remove the whiteboard binding",
    );
    expect(onValidityChange).toHaveBeenLastCalledWith(false);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "base-supported" } });
    await waitFor(() => expect(onValidityChange).toHaveBeenLastCalledWith(true));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } });
    await waitFor(() => expect(onValidityChange).toHaveBeenLastCalledWith(false));
  });
});
