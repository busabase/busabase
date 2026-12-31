import {
  mergeSearchIntoHref as mergeSpaLinkSearch,
  PAGE_LOCAL_SEARCH_PARAMS,
} from "openlib/ui/dashboard";
import { describe, expect, it } from "vitest";
import { recordShareUrl } from "../utils/share-url";
import { mergeSearchIntoHref } from "./link-search";
import {
  RECORD_PREVIEW_PARAM,
  readRecordPreviewId,
  writeRecordPreviewId,
} from "./record-preview-url";
import { SOURCE_VIEW_PARAM, withRecordLayout, withSourceView } from "./source-view-url";

describe("record preview URL", () => {
  it("reads the record named by ?record= and ignores a blank value", () => {
    expect(readRecordPreviewId("?recordPage=2&record=rec_1")).toBe("rec_1");
    expect(readRecordPreviewId("record=%20")).toBeNull();
    expect(readRecordPreviewId("")).toBeNull();
  });

  it("writes and clears the param while keeping the view's other state", () => {
    const opened = writeRecordPreviewId("space=tnl_a&recordPage=3", "rec_1");
    expect(new URLSearchParams(opened).get("record")).toBe("rec_1");
    expect(new URLSearchParams(opened).get("recordPage")).toBe("3");
    expect(writeRecordPreviewId(opened, null)).toBe("space=tnl_a&recordPage=3");
  });

  it("never carries an open dialog into another page's link", () => {
    expect(PAGE_LOCAL_SEARCH_PARAMS).toContain(RECORD_PREVIEW_PARAM);
    // Sidebar, breadcrumbs and every other SPALink drop it too.
    expect(mergeSpaLinkSearch("/base/other", "space=tnl_a&record=rec_1")).toBe(
      "/base/other?space=tnl_a",
    );
    expect(mergeSearchIntoHref("/base/crm/rec_1", "space=tnl_a&record=rec_1")).toBe(
      "/base/crm/rec_1?space=tnl_a",
    );
    expect(mergeSearchIntoHref("/inbox/cr_1", "record=rec_1")).toBe("/inbox/cr_1");
    // How another page's list was shown stays with that page.
    const list = "changeList=merged&inboxPage=4&inboxPageSize=25&commentList=open&inboxKind=tasks";
    expect(mergeSearchIntoHref("/base/crm", `space=tnl_a&${list}`)).toBe("/base/crm?space=tnl_a");
    expect(mergeSearchIntoHref("/inbox/crq_1", "changeList=merged&inboxPage=4")).toBe(
      "/inbox/crq_1?changeList=merged&inboxPage=4",
    );
    // The default-view redirect names the param itself and keeps it.
    expect(mergeSearchIntoHref("/base/crm/grid?record=rec_1", "record=rec_1")).toBe(
      "/base/crm/grid?record=rec_1",
    );
  });
});

describe("source-view query ownership", () => {
  const search = "space=tnl_a&demo=1&lang=en&view=review&fromView=board&record=rec_preview";

  it("drops an implicit source through both link mergers while preserving app context", () => {
    expect(PAGE_LOCAL_SEARCH_PARAMS).toContain(SOURCE_VIEW_PARAM);
    const href = mergeSpaLinkSearch(mergeSearchIntoHref("/base/other/rec_2", search), search);
    expect(Object.fromEntries(new URL(href, "http://localhost").searchParams)).toEqual({
      space: "tnl_a",
      demo: "1",
      lang: "en",
      view: "review",
    });
  });

  it("keeps an explicitly chosen source for same-record navigation through both mergers", () => {
    for (const suffix of ["", "/edit", "/activity"]) {
      const path = withSourceView(`/base/crm/rec_1${suffix}`, "calendar");
      const href = mergeSpaLinkSearch(mergeSearchIntoHref(path, search), search);
      expect(Object.fromEntries(new URL(href, "http://localhost").searchParams)).toEqual({
        space: "tnl_a",
        demo: "1",
        lang: "en",
        view: "review",
        fromView: "calendar",
      });
    }
  });
});

describe("record layout query ownership", () => {
  const search = "space=tnl_1&lang=en&layout=rly_1&fromView=grid&record=rec_1";

  it("retains a shared layout only for same-record links and strips it on close", () => {
    const next = withRecordLayout(withSourceView("/base/a/rec_1/edit", "grid"), search);
    const edit = mergeSpaLinkSearch(mergeSearchIntoHref(next, search), search);
    expect(edit).toBe("/base/a/rec_1/edit?space=tnl_1&lang=en&fromView=grid&layout=rly_1");
    expect(mergeSpaLinkSearch("/base/a/rec_2", search)).toBe("/base/a/rec_2?space=tnl_1&lang=en");
    expect(mergeSearchIntoHref("/home", search)).toBe("/home?space=tnl_1&lang=en");
    expect(writeRecordPreviewId(search, null)).toBe("space=tnl_1&lang=en&fromView=grid");
    expect(writeRecordPreviewId(search, "rec_2")).not.toContain("layout=");
  });

  it("limits layout cleanup to Base navigation", () => {
    expect(mergeSpaLinkSearch("/home", "layout=rly_1", "/base/a/rec_1")).toBe("/home");
    expect(mergeSpaLinkSearch("/home", "layout=space", "/dashboard")).toBe("/home?layout=space");
  });

  it.each(["default", "rly_1"])(
    "shares the selected layout %s on a clean canonical URL",
    (layout) => {
      const url = recordShareUrl(
        `https://example.test/dashboard/acme/base/a/grid?${search}`,
        "nod_a",
        "rec_1",
        layout,
      );
      expect(url).toBe(`https://example.test/dashboard/acme/base/nod_a/rec_1?layout=${layout}`);
    },
  );
});
