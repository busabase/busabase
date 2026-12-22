import { describe, expect, it } from "vitest";
import {
  canPinRecordLayoutField,
  createRecordLayoutInputSchema,
  recordLayoutConfigSchema,
  updateRecordLayoutInputSchema,
} from "./record-layout-schemas";

describe("record layout input", () => {
  it("keeps untitled fields in reading order and applies defaults only to a supplied config", () => {
    const fields = ["stage", "amount"];
    const created = createRecordLayoutInputSchema.parse({
      baseId: "base_1",
      name: " Sales ",
      config: { sections: [{ fieldIds: fields }] },
    });
    expect(created.name).toBe("Sales");
    expect(created.config).toEqual({
      pinnedFieldIds: [],
      hideEmptyFields: false,
      sections: [{ title: "", collapsed: false, fieldIds: fields }],
    });
    const target = { baseId: "base_1", layoutId: "layout_1" };
    expect(
      updateRecordLayoutInputSchema.parse({ ...target, name: "Follow-up" }),
    ).not.toHaveProperty("config");
    expect(updateRecordLayoutInputSchema.safeParse(target).success).toBe(false);
    expect(updateRecordLayoutInputSchema.safeParse({ ...target, name: "Default" }).success).toBe(
      false,
    );
  });

  it("accepts eight pins, preserves the legacy empty-field flag and rejects a ninth pin", () => {
    const pinnedFieldIds = ["stage", "owner", "due", "amount", "email", "phone", "status", "city"];
    const saved = recordLayoutConfigSchema.parse({ pinnedFieldIds, hideEmptyFields: true });
    expect(saved).toMatchObject({ pinnedFieldIds, hideEmptyFields: true });
    expect(
      recordLayoutConfigSchema.safeParse({ pinnedFieldIds: [...pinnedFieldIds, "zip"] }).success,
    ).toBe(false);
  });

  it("rejects repeated fields and undeclared section settings", () => {
    for (const config of [
      { pinnedFieldIds: ["stage"], sections: [{ fieldIds: ["stage"] }] },
      { sections: [{ fieldIds: ["owner"] }, { fieldIds: ["owner"] }] },
      { sections: [{ fieldIds: ["owner"], sections: [] }] },
    ]) {
      expect(recordLayoutConfigSchema.safeParse(config).success).toBe(false);
    }
  });

  it("allows concise values beside the title and reserves full rows for documents and collections", () => {
    expect(canPinRecordLayoutField("select")).toBe(true);
    expect(canPinRecordLayoutField("number")).toBe(true);
    expect(canPinRecordLayoutField("attachment")).toBe(false);
    expect(canPinRecordLayoutField("markdown")).toBe(false);
    expect(canPinRecordLayoutField("relation")).toBe(false);
  });
});
