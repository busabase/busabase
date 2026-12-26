import type { FormBoundFieldVO, FormFieldBindingVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import {
  buildFormSubmissionValues,
  getFormControlKind,
  hasMissingRequiredFormValue,
} from "./form-fields";

const field = (type: FormBoundFieldVO["type"], slug: string = type): FormBoundFieldVO => ({
  slug,
  name: slug,
  type,
  choices: [],
});

const binding = (inputName: string, fieldSlug = inputName): FormFieldBindingVO => ({
  inputName,
  fieldSlug,
  required: true,
});

describe("getFormControlKind", () => {
  it("matches generated web form controls", () => {
    expect(getFormControlKind(field("markdown"))).toBe("textarea");
    expect(getFormControlKind(field("checkbox"))).toBe("checkbox");
    expect(getFormControlKind(field("select"))).toBe("select");
    expect(getFormControlKind(field("multiselect"))).toBe("multiselect");
    expect(getFormControlKind(field("phone"))).toBe("tel");
    expect(getFormControlKind(field("embed"))).toBe("url");
    expect(getFormControlKind(field("formula"))).toBe("text");
  });
});

describe("hasMissingRequiredFormValue", () => {
  it("treats blank strings and empty arrays as missing while preserving false", () => {
    const bindings = [binding("title"), binding("tags"), binding("approved")];
    expect(hasMissingRequiredFormValue(bindings, { title: " ", tags: [], approved: false })).toBe(
      true,
    );
    expect(
      hasMissingRequiredFormValue(bindings, {
        title: "Ready",
        tags: ["product"],
        approved: false,
      }),
    ).toBe(false);
  });
});

describe("buildFormSubmissionValues", () => {
  it("converts valid numeric controls and keeps other values unchanged", () => {
    const bindings = [binding("score"), binding("approved")];
    const fields = new Map([
      ["score", field("number", "score")],
      ["approved", field("checkbox", "approved")],
    ]);
    expect(buildFormSubmissionValues(bindings, fields, { score: "42.5", approved: false })).toEqual(
      { score: 42.5, approved: false },
    );
  });
});

describe("files and web-only fields in a generated form", () => {
  it("submits uploaded files, and an empty list when none were added", () => {
    const fields = new Map([
      ["photos", field("attachment", "photos")],
      ["folder", field("drive", "folder")],
    ]);
    const ref = { id: "a1", fileName: "现场.jpg", url: "/api/storage/a1" };
    expect(
      buildFormSubmissionValues([binding("photos"), binding("folder")], fields, { photos: [ref] }),
    ).toEqual({ photos: [ref], folder: [] });
  });

  it("asks for a file when the Form requires one", () => {
    const required = [{ ...binding("photos"), required: true }];
    expect(hasMissingRequiredFormValue(required, { photos: [] })).toBe(true);
    expect(hasMissingRequiredFormValue(required, { photos: [{ id: "a1" }] })).toBe(false);
  });

  it("never offers a text box for a structured value, and leaves it out of the answer", () => {
    for (const type of ["relation", "member", "whiteboard"] as const) {
      expect(getFormControlKind(field(type, "x"))).toBe("webOnly");
    }
    const fields = new Map([["owner", field("member", "owner")]]);
    expect(buildFormSubmissionValues([binding("owner")], fields, {})).toEqual({});
  });
});

describe("date fields in a generated form", () => {
  it("submits typed day text as the day it names", () => {
    const fields = new Map([["due", field("date", "due")]]);
    expect(buildFormSubmissionValues([binding("due")], fields, { due: " 2026-10-02 " })).toEqual({
      due: "2026-10-02",
    });
  });

  it("submits date-time text with the bound field zone's offset", () => {
    const due = {
      ...field("date", "due"),
      options: { date: { includeTime: true, timezone: "Asia/Shanghai" } },
    } as FormBoundFieldVO;
    const fields = new Map([["due", due]]);
    expect(
      buildFormSubmissionValues([binding("due")], fields, { due: "2026-10-02 18:00" }),
    ).toEqual({ due: "2026-10-02T18:00:00+08:00" });
  });
});
