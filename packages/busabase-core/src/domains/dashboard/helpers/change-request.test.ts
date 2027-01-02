import type { ChangeRequestVO, OperationVO, RecordVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import { dashboardDe } from "../../../i18n/de";
import { coreMessagesEn } from "../../../i18n/messages";
import { dashboardZhCN } from "../../../i18n/zh-CN";
import { LIST_OMITTED_LONG_TEXT_VALUE } from "../utils/list-payload-preview";
import {
  getChangedFields,
  getChangeRequestSummary,
  getChangeRequestTitle,
  getOperationImpact,
  getOperationLabel,
  getOperationTitle,
  getRecordTitle,
  getRestoredSlugChanges,
  getRestoreToastMessage,
  getViewMoveTargetPosition,
  groupSameChangeRequests,
} from "./change-request";
import { shortIdentifier } from "./format";

const change = (name: string, fromSlug: string, toSlug: string) => ({
  nodeId: `nod_${toSlug}`,
  nodeType: "base",
  name,
  fromSlug,
  toSlug,
});

describe("getRestoredSlugChanges", () => {
  it("reads the entries the merge engine wrote", () => {
    const entry = change("base1", "base1", "base1-2");
    expect(getRestoredSlugChanges({ mergeSummary: { slugChanges: [entry] } })).toEqual([entry]);
  });

  it("returns nothing for change requests merged before slug changes were recorded", () => {
    expect(getRestoredSlugChanges({ mergeSummary: {} })).toEqual([]);
    expect(getRestoredSlugChanges({ mergeSummary: { slugChanges: "base1-2" } })).toEqual([]);
  });

  it("drops malformed entries instead of rendering half of one", () => {
    const entry = change("base1", "base1", "base1-2");
    expect(
      getRestoredSlugChanges({
        mergeSummary: { slugChanges: [null, { nodeId: "nod_x", toSlug: "x-2" }, entry] },
      }),
    ).toEqual([entry]);
  });
});

describe("getRestoreToastMessage", () => {
  const copy = coreMessagesEn.base;

  it("keeps the plain toast when nothing moved", () => {
    expect(getRestoreToastMessage({ mergeSummary: {} }, copy, "Base restored")).toBe(
      "Base restored",
    );
  });

  it("names the new slug when one item moved", () => {
    expect(
      getRestoreToastMessage(
        { mergeSummary: { slugChanges: [change("base1", "base1", "base1-2")] } },
        copy,
        "Base restored",
      ),
    ).toBe('base1 restored. Its slug "base1" was taken, so it is now "base1-2".');
  });

  it("counts the moved items when a folder brought several back", () => {
    expect(
      getRestoreToastMessage(
        {
          mergeSummary: {
            slugChanges: [change("rep", "rep", "rep-3"), change("spec", "spec", "spec-2")],
          },
        },
        copy,
        "folder restored",
      ),
    ).toContain("2 items had their slug taken");
  });
});

describe("view move impact", () => {
  const viewUpdate = (
    payload: Record<string, unknown>,
    baseFields: Record<string, unknown> | null = {
      name: "Board",
      description: "",
      config: { filters: [], sorts: [] },
      position: 2,
    },
  ) =>
    ({
      operation: "view_update",
      targetViewId: "viw_board_123456",
      mergedViewId: null,
      baseFields,
      headCommit: { payload },
    }) as unknown as OperationVO;

  it("reads a position-only update as a move, counting tabs from 1", () => {
    const operation = viewUpdate({ position: 0 });
    expect(getViewMoveTargetPosition(operation)).toBe(0);
    expect(getOperationImpact(operation, coreMessagesEn)).toBe(
      `Moves view ${shortIdentifier("viw_board_123456")} to position 1`,
    );
  });

  it("keeps calling an update that also edits the view an update", () => {
    const renamed = viewUpdate({
      name: "Kanban",
      description: "",
      config: { filters: [], sorts: [] },
      position: 0,
    });
    expect(getViewMoveTargetPosition(renamed)).toBeNull();
    expect(getOperationImpact(renamed, coreMessagesEn)).toBe(
      `Updates view ${shortIdentifier("viw_board_123456")}`,
    );
    expect(getViewMoveTargetPosition(viewUpdate({ name: "Board" }))).toBeNull();
  });

  it("treats an unchanged snapshot carried along with the move as a move", () => {
    expect(
      getViewMoveTargetPosition(
        viewUpdate({
          name: "Board",
          description: "",
          config: { sorts: [], filters: [] },
          position: 3,
        }),
      ),
    ).toBe(3);
  });
});

describe("getRecordTitle with a compact row", () => {
  it("falls back to the record id instead of showing an omission marker", () => {
    const record = {
      id: "rec_long_title_123456789",
      base: {
        fields: [{ id: "f1", slug: "title", name: "Title", type: "text", options: {} }],
      },
      headCommit: { payload: { title: LIST_OMITTED_LONG_TEXT_VALUE } },
    } as unknown as RecordVO;
    expect(getRecordTitle(record, coreMessagesEn)).toBe(shortIdentifier(record.id));
  });
});

describe("a File node's new version", () => {
  const fileVersion = (payload: Record<string, unknown>) =>
    ({
      operation: "file_version_update",
      nodeId: "nodmxhvaiw6jhhyvd3",
      headCommitId: "cmtmxhviiowgeo2397",
      baseFields: null,
      headCommit: { payload, message: "Upload a new version" },
    }) as unknown as OperationVO;

  it("is titled by the uploaded file, not by a commit or node id", () => {
    const operation = fileVersion({ assetId: "ast_r14", fileName: "Partner deck r14.pdf" });
    expect(getOperationTitle(operation, null, coreMessagesEn)).toBe("Partner deck r14.pdf");
    expect(
      getChangeRequestTitle(
        { operationCount: 1, primaryOperation: operation } as unknown as ChangeRequestVO,
        coreMessagesEn,
      ),
    ).toBe("Upload new version Partner deck r14.pdf");
    expect(getOperationImpact(operation, coreMessagesEn)).toBe(
      "Upload new version Partner deck r14.pdf",
    );
  });

  it("falls back to the generic label when an old payload has no file name", () => {
    const operation = fileVersion({ assetId: "ast_r14" });
    expect(getOperationTitle(operation, null, coreMessagesEn)).toBe("Upload new version");
  });
});

it("names a new page in the reader's language", () => {
  const operation = {
    operation: "node_create",
    headCommit: { payload: { nodeType: "doc" } },
  } as unknown as OperationVO;
  expect(getOperationLabel(operation)).toBe("Create doc");
  expect(getOperationLabel(operation, coreMessagesEn)).toBe("Create doc");
  expect(getOperationLabel(operation, dashboardZhCN)).toBe("创建文档");
  expect(getOperationLabel(operation, dashboardDe)).toBe("Erstellen Dokument");
});

describe("what a row of the list says", () => {
  const base = {
    id: "bse_people",
    name: "People",
    fields: [
      { id: "fld_name", slug: "name", name: { en: "Name" }, type: "text", position: 0 },
      { id: "fld_note", slug: "note", name: { en: "Note" }, type: "longtext", position: 1 },
      { id: "fld_rare", slug: "rare", name: { en: "Rare" }, type: "select", position: 2 },
    ],
  };
  const operation = (
    kind: string,
    payload: Record<string, unknown>,
    more: Record<string, unknown> = {},
  ) => ({
    operation: kind,
    headCommitId: "cmtmy6tsg7yxv2wdwh",
    baseFields: null,
    headCommit: { payload, message: "Add people" },
    ...more,
  });
  const change = (
    operations: ReturnType<typeof operation>[],
    more: Record<string, unknown> = {},
  ): ChangeRequestVO =>
    ({
      id: "crq_1",
      base,
      status: "in_review",
      submittedBy: "u1",
      operations,
      primaryOperation: operations[0],
      operationCount: operations.length,
      ...more,
    }) as unknown as ChangeRequestVO;
  const person = (name: string) => operation("record_create", { name });

  it("names the records that several operations are about", () => {
    const people = change([person("Ada"), person("Alan")]);
    expect(getChangeRequestTitle(people, coreMessagesEn)).toBe("Create 2 records: Ada, Alan");
    expect(getChangeRequestTitle(people, dashboardZhCN)).toBe("创建 2 条记录：Ada、Alan");
    expect(getChangeRequestTitle(people)).toBe("Create 2 records: Ada, Alan");
  });

  it("does not say what it cannot know about the rest of a big import", () => {
    const imported = change([person("Ada"), person("Alan")], { operationCount: 50 });
    expect(getChangeRequestTitle(imported, coreMessagesEn)).toBe("50 changes: Ada, Alan…");
    // It used to count the two that came along.
    expect(getChangeRequestSummary(imported, coreMessagesEn)).toBe("50 items");
  });

  it("counts different kinds together, and one record once", () => {
    const mixed = change([
      person("Ada"),
      operation("record_update", { note: "x" }, { baseFields: { name: "Ada", note: "" } }),
      operation("base_add_field", { name: { en: "Born" }, slug: "born" }),
    ]);
    expect(getChangeRequestTitle(mixed, coreMessagesEn)).toBe("3 changes: Ada, Born");
  });

  it("names the column and both types, never a commit", () => {
    const convert = (payload: Record<string, unknown>) =>
      getChangeRequestTitle(
        change([
          operation("base_convert_field", { fromType: "select", newType: "checkbox", ...payload }),
        ]),
        dashboardZhCN,
      );
    expect(convert({ fieldId: "fld_rare" })).toBe("转换字段 Rare (单选 → 复选框)");
    // The column is gone since.
    expect(convert({ fieldId: "fld_gone" })).toBe("转换字段 单选 → 复选框");
  });

  it("does not end in the word none where there is no node to name", () => {
    const remove = operation("base_delete_field", { fieldId: "fld_rare" });
    expect(getOperationImpact(remove as unknown as OperationVO, dashboardZhCN)).toBe("删除字段");
  });

  it("lists the fields that change, not all that were sent along", () => {
    const update = (payload: Record<string, unknown>, baseFields: Record<string, unknown>) =>
      getChangedFields(change([operation("record_update", payload, { baseFields })]));
    expect(update({ name: "Ada", note: "new", rare: null }, { name: "Ada", note: "old" })).toEqual({
      isComplete: true,
      names: ["Note"],
    });
    // Both long texts were left out of the list, so whether they differ is not known.
    expect(
      update(
        { name: "Ada L.", note: LIST_OMITTED_LONG_TEXT_VALUE },
        { name: "Ada", note: LIST_OMITTED_LONG_TEXT_VALUE },
      ),
    ).toEqual({ isComplete: false, names: ["Name"] });
    expect(getChangedFields(change([person("Ada")]))).toEqual({ isComplete: true, names: [] });
  });

  it("puts copies of one change together, and only real copies", () => {
    const ada = (more: Record<string, unknown>) => change([person("Ada")], more);
    const groups = groupSameChangeRequests([
      ada({ id: "crq_1" }),
      change([person("Alan")], { id: "crq_2" }),
      ada({ id: "crq_3" }),
      ada({ id: "crq_4", submittedBy: "u2" }),
      ada({ id: "crq_5", status: "approved" }),
      // The same first one of many says nothing about the others.
      ada({ id: "crq_6", operationCount: 9 }),
      ada({ id: "crq_7", operationCount: 9 }),
    ]);
    expect(groups.map(({ copies, first }) => [first.id, ...copies.map(({ id }) => id)])).toEqual([
      ["crq_1", "crq_3"],
      ["crq_2"],
      ["crq_4"],
      ["crq_5"],
      ["crq_6"],
      ["crq_7"],
    ]);
  });

  it("does not call two alike when a long text was left out of both", () => {
    const long = (id: string) =>
      change([operation("record_create", { name: "Ada", note: LIST_OMITTED_LONG_TEXT_VALUE })], {
        id,
      });
    expect(groupSameChangeRequests([long("crq_1"), long("crq_2")])).toHaveLength(2);
  });
});
