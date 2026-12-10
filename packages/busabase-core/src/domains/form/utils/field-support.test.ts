import { describe, expect, it } from "vitest";
import { isHiddenOnCreate } from "../../base/field-types";
import { getFormConfigurationIssues, isSupportedFormFieldType } from "./field-support";

describe("Form field support", () => {
  it("excludes whiteboards only from Forms, keeping Base creation editable", () => {
    expect(isSupportedFormFieldType("whiteboard")).toBe(false);
    expect(isHiddenOnCreate("whiteboard")).toBe(false);
    for (const type of ["html", "code", "json", "yaml", "markdown", "longtext"] as const) {
      expect(isSupportedFormFieldType(type)).toBe(true);
    }
  });

  it("keeps system and AI fields out of Form setup", () => {
    for (const type of [
      "created_time",
      "updated_time",
      "created_by",
      "updated_by",
      "auto_number",
      "formula",
      "lookup",
      "ai_summary",
      "ai_tags",
    ] as const) {
      expect(isSupportedFormFieldType(type)).toBe(false);
    }
  });

  it("distinguishes legacy whiteboard bindings from unbound required whiteboards", () => {
    expect(
      getFormConfigurationIssues(
        [{ slug: "drawing", type: "whiteboard" }],
        [{ fieldSlug: "drawing" }],
      ),
    ).toEqual(["whiteboard_binding"]);
    expect(
      getFormConfigurationIssues(
        [{ slug: "drawing", type: "whiteboard", required: true }],
        [{ fieldSlug: "title" }],
      ),
    ).toEqual(["required_whiteboard"]);
    expect(
      getFormConfigurationIssues(
        [{ slug: "drawing", type: "whiteboard" }],
        [{ fieldSlug: "title" }],
      ),
    ).toEqual([]);
  });
});
