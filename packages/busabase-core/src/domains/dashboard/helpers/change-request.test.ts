import type { ChangeRequestVO, OperationVO, RecordVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import { dashboardDe } from "../../../i18n/de";
import { coreMessagesEn } from "../../../i18n/messages";
import { dashboardZhCN } from "../../../i18n/zh-CN";
import { LIST_OMITTED_LONG_TEXT_VALUE } from "../utils/list-payload-preview";
import {
  getChangeRequestTitle,
  getOperationImpact,
  getOperationLabel,
  getOperationTitle,
  getRecordTitle,
  getRestoredSlugChanges,
  getRestoreToastMessage,
  getViewMoveTargetPosition,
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
    expect(getOperationTitle(operation, null, coreMessagesEn)).toBe(
      `Upload new version ${shortIdentifier("cmtmxhviiowgeo2397")}`,
    );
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
