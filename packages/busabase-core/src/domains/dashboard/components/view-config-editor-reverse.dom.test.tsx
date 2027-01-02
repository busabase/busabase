// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { BaseFieldVO, ViewVO } from "busabase-contract/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { ViewConfigEditorDialog } from "./view-config-editor";

// A reverse relation column is computed from links, so the server refuses to
// filter or sort by it. The view editor must not offer it in the first place.
const fields: BaseFieldVO[] = [
  {
    id: "name-id",
    baseId: "companies",
    slug: "name",
    name: "Name",
    type: "text",
    required: true,
    position: 0,
    options: {},
  },
  {
    id: "owner-id",
    baseId: "companies",
    slug: "owner",
    name: "Owner",
    type: "relation",
    required: false,
    position: 1,
    options: { targetBaseId: "people", multiple: false },
  },
  {
    id: "deals-id",
    baseId: "companies",
    slug: "deals",
    name: "Deals",
    type: "relation",
    required: false,
    position: 2,
    options: { targetBaseId: "deals-base", multiple: true, reverseOfFieldId: "company-id" },
  },
];

const view = {
  id: "view-1",
  baseId: "companies",
  name: "All",
  slug: "all",
  type: "table",
  config: { filters: [], sorts: [] },
} as unknown as ViewVO;

const renderDialog = (section: "filters" | "sorts", focusedFieldId?: string) =>
  render(
    <CoreI18nProvider locale="en">
      <ViewConfigEditorDialog
        fields={fields}
        onClose={() => {}}
        onSubmit={vi.fn(async () => {})}
        request={{ focusedFieldId, section, source: "toolbar" }}
        view={view}
      />
    </CoreI18nProvider>,
  );

// jsdom lacks the pointer-capture and scrolling calls the dropdown makes on open.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.scrollIntoView ??= () => {};

const optionLabels = (trigger: HTMLElement) => {
  fireEvent.keyDown(trigger, { key: "Enter" });
  return screen.getAllByRole("option").map((option) => option.textContent);
};

afterEach(cleanup);

describe("view editor and reverse relation columns", () => {
  it("does not offer a reverse column as a filter field", () => {
    renderDialog("filters");
    fireEvent.click(screen.getByRole("button", { name: "Add filter" }));
    const select = screen.getByLabelText("Filter 1 field");
    expect(optionLabels(select)).toEqual(["Name", "Owner"]);
  });

  it("does not offer a reverse column as a sort field", () => {
    renderDialog("sorts");
    fireEvent.click(screen.getByRole("button", { name: "Add sort" }));
    const select = screen.getByLabelText("Sort 1 field");
    expect(optionLabels(select)).toEqual(["Name", "Owner"]);
  });

  it("adds no condition when opened focused on a reverse column", () => {
    renderDialog("filters", "deals-id");
    expect(screen.queryByLabelText("Filter 1 field")).toBeNull();
  });

  it("still pre-fills a condition when opened focused on a normal field", () => {
    renderDialog("filters", "owner-id");
    expect(screen.getByLabelText("Filter 1 field").dataset.value).toBe("owner-id");
  });
});
