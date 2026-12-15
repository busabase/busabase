// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  AssetAttachmentRef,
  FormBoundFieldVO,
  FormFieldBindingVO,
} from "busabase-contract/types";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GeneratedFormField } from "./generated-form-field";

afterEach(cleanup);

const field: FormBoundFieldVO = {
  slug: "delivery",
  name: "Delivery",
  type: "text",
  choices: [],
  help: {
    description: "Actual acceptance date; leave empty until accepted.",
    example: "2026-10-14",
  },
};
const binding: FormFieldBindingVO = { fieldSlug: "delivery", inputName: "delivery" };

describe("generated form filling guidance", () => {
  it("inherits instructions, keeps them visible after entering a value, and never writes the example", () => {
    const onChange = vi.fn();
    const props = { binding, field, label: "Delivery", onChange };
    const view = render(<GeneratedFormField {...props} value="" />);
    const input = screen.getByLabelText("Delivery") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(onChange).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-describedby")).toBe("form-field-delivery-help");
    fireEvent.change(input, { target: { value: "My delivery" } });
    expect(onChange).toHaveBeenCalledWith("My delivery");
    view.rerender(<GeneratedFormField {...props} value="My delivery" />);
    expect(screen.getByText(field.help?.description ?? "")).toBeTruthy();
    expect(screen.getByText(/2026-10-14/)).toBeTruthy();
  });

  it("uses a form-specific description and preserves the field example", () => {
    render(
      <GeneratedFormField
        binding={{ ...binding, help: "Confirm this month's delivery." }}
        field={field}
        label="Delivery"
        onChange={vi.fn()}
        value=""
      />,
    );
    expect(screen.getByText("Confirm this month's delivery.")).toBeTruthy();
    expect(screen.queryByText(field.help?.description ?? "")).toBeNull();
    expect(screen.getByText(/2026-10-14/)).toBeTruthy();
  });

  it("supports intentional empty overrides and omits empty help regions", () => {
    render(
      <GeneratedFormField
        binding={{ ...binding, help: "" }}
        field={{ ...field, help: { description: "Inherited" } }}
        label="Delivery"
        onChange={vi.fn()}
        value="Existing"
      />,
    );
    expect(screen.queryByText("Inherited")).toBeNull();
    expect(screen.getByLabelText("Delivery").hasAttribute("aria-describedby")).toBe(false);
  });

  it("associates date guidance with the accessible date-picker trigger", () => {
    render(
      <GeneratedFormField
        binding={binding}
        field={{ ...field, type: "date" }}
        label="Delivery"
        onChange={vi.fn()}
        value=""
      />,
    );
    expect(screen.getByRole("button", { name: "Delivery" }).getAttribute("aria-describedby")).toBe(
      "form-field-delivery-help",
    );
  });

  it("offers a file upload for a drive field and lands the files at its root", async () => {
    const onChange = vi.fn();
    const onUploadAttachment = vi.fn(
      async (file: File) =>
        ({
          id: `ast_${file.name}`,
          assetId: `ast_${file.name}`,
          url: `https://example.com/${file.name}`,
          fileName: file.name,
          mimeType: file.type,
          size: file.size,
        }) as AssetAttachmentRef,
    );
    const existing = {
      id: "ast_old",
      url: "https://example.com/old",
      fileName: "quote.pdf",
      mimeType: "application/pdf",
      size: 1,
      path: "quote.pdf",
    };
    const view = render(
      <GeneratedFormField
        binding={binding}
        field={{ ...field, type: "drive", help: undefined }}
        label="Documents"
        onChange={onChange}
        onUploadAttachment={onUploadAttachment}
        value={[existing]}
      />,
    );
    const input = view.container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(view.container.querySelector('input[type="text"]')).toBeNull();
    fireEvent.change(input, {
      target: { files: [new File(["x"], "quote.pdf", { type: "application/pdf" })] },
    });
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(
      (onChange.mock.calls[0]?.[0] as Array<{ id: string; path: string }>).map((entry) => [
        entry.id,
        entry.path,
      ]),
    ).toEqual([
      ["ast_old", "quote.pdf"],
      ["ast_quote.pdf", "quote (2).pdf"],
    ]);
  });
});

describe("shared generated form inputs", () => {
  it("uses the shared multi picker, preserves color and emits choice IDs", () => {
    const changed = vi.fn();
    function Harness() {
      const [value, setValue] = useState<unknown>([]);
      return (
        <GeneratedFormField
          binding={binding}
          field={{
            ...field,
            type: "multiselect",
            choices: [
              { id: "alpha", name: "Alpha", color: "blue" },
              { id: "beta", name: "Beta", color: "green" },
            ],
          }}
          label="Teams"
          onChange={(next) => {
            changed(next);
            setValue(next);
          }}
          value={value}
        />
      );
    }
    const { container } = render(<Harness />);
    expect(container.querySelector("select")).toBeNull();
    const trigger = screen.getByRole("button", { name: "Teams" });
    expect(trigger.getAttribute("data-input-name")).toBe("delivery");
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("option", { name: "Alpha" }));
    fireEvent.click(screen.getByRole("option", { name: "Beta" }));
    expect(changed).toHaveBeenLastCalledWith(["alpha", "beta"]);
    fireEvent.click(screen.getByRole("button", { name: "Remove Alpha" }));
    expect(changed).toHaveBeenLastCalledWith(["beta"]);
  });

  it("keeps required Base choices required and passes Form help to the shared picker", () => {
    render(
      <GeneratedFormField
        binding={{ ...binding, help: "Choose your team." }}
        field={{ ...field, type: "select", required: true, choices: [{ id: "a", name: "Alpha" }] }}
        label="Team"
        onChange={vi.fn()}
        value="a"
      />,
    );
    const trigger = screen.getByRole("button", { name: "Team" });
    expect(trigger.getAttribute("aria-describedby")).toContain("form-field-delivery-help");
    fireEvent.click(trigger);
    expect(screen.queryByRole("button", { name: "Clear selection" })).toBeNull();
    expect(screen.getByText("Choose your team.")).not.toBeNull();
  });

  it("offers Markdown preview and preserves the draft across preview/edit switches", async () => {
    render(
      <GeneratedFormField
        binding={binding}
        field={{ ...field, type: "markdown" }}
        label="Notes"
        onChange={vi.fn()}
        value="**Important**"
      />,
    );
    const preview = screen.getByRole("button", { name: "Preview" });
    fireEvent.click(preview);
    // The Markdown renderer is lazy-loaded; wait for the rendered emphasis.
    expect(await screen.findByText("Important", { selector: "strong" })).not.toBeNull();
    fireEvent.click(preview);
    expect((screen.getByRole("textbox", { name: "Notes" }) as HTMLTextAreaElement).value).toBe(
      "**Important**",
    );
  });

  it.each(["html", "code", "json", "yaml"] as const)(
    "keeps %s as a raw textarea without a preview or execution surface",
    (type) => {
      const { container } = render(
        <GeneratedFormField
          binding={binding}
          field={{ ...field, type }}
          label="Raw content"
          onChange={vi.fn()}
          value="<script>window.executed = true</script>"
        />,
      );
      expect(screen.getByRole("textbox", { name: "Raw content" }).tagName).toBe("TEXTAREA");
      expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
      expect(container.querySelector("iframe,script")).toBeNull();
    },
  );

  it("renders no text input or canvas for a legacy whiteboard binding", () => {
    const { container } = render(
      <GeneratedFormField
        binding={binding}
        field={{ ...field, type: "whiteboard" }}
        label="Drawing"
        onChange={vi.fn()}
        value=""
      />,
    );
    expect(container.childElementCount).toBe(0);
  });
});
