import { describe, expect, it } from "vitest";
import {
  canonicalFolderModeTarget,
  folderModeInnerPath,
  folderModeOutgoingPath,
  isUnderFolderModeBase,
  keepFolderMode,
  parseFolderModeLocation,
  withoutFolderMode,
} from "./folder-mode-route";

describe("folder mode URLs", () => {
  it("reads the folder and the ordinary route inside it", () => {
    expect(parseFolderModeLocation("/f/sales-kit")).toEqual({ folderSlug: "sales-kit", rest: "/" });
    expect(parseFolderModeLocation("/f/sales-kit/")).toEqual({
      folderSlug: "sales-kit",
      rest: "/",
    });
    expect(parseFolderModeLocation("/f/sales-kit/doc/price-list?x=1")).toEqual({
      folderSlug: "sales-kit",
      rest: "/doc/price-list",
    });
    expect(parseFolderModeLocation("/f/%E9%94%80%E5%94%AE/doc/a")).toEqual({
      folderSlug: "销售",
      rest: "/doc/a",
    });
  });

  it("leaves every ordinary location alone, the old folder page included", () => {
    expect(parseFolderModeLocation("/folder/sales-kit")).toBeNull();
    expect(parseFolderModeLocation("/home")).toBeNull();
    expect(parseFolderModeLocation("/f")).toBeNull();
    expect(parseFolderModeLocation("/f/")).toBeNull();
    expect(parseFolderModeLocation("/files/x")).toBeNull();
    expect(withoutFolderMode("/inbox")).toBe("/inbox");
    expect(withoutFolderMode("/f/sales/inbox/cr_1")).toBe("/inbox/cr_1");
  });

  it("shows the folder page as the folder's home, and links to it land on the folder root", () => {
    expect(folderModeInnerPath("/", "sales")).toBe("/folder/sales");
    expect(folderModeInnerPath("/home", "sales")).toBe("/folder/sales");
    expect(folderModeInnerPath("/doc/a", "sales")).toBe("/doc/a");
    expect(canonicalFolderModeTarget("/folder/sales", "sales")).toBe("/");
    expect(canonicalFolderModeTarget("/folder/sales?tab=files", "sales")).toBe("/?tab=files");
    expect(canonicalFolderModeTarget("/home", "sales")).toBe("/");
    expect(canonicalFolderModeTarget("/folder/other", "sales")).toBe("/folder/other");
  });

  it("keeps a host navigation inside the current folder", () => {
    expect(keepFolderMode("/f/sales/doc/a", "/doc/new")).toBe("/f/sales/doc/new");
    expect(keepFolderMode("/f/sales", "/")).toBe("/f/sales");
    expect(keepFolderMode("/f/sales", "/inbox/cr_1")).toBe("/f/sales/inbox/cr_1");
    expect(keepFolderMode("/doc/a", "/doc/new")).toBe("/doc/new");
  });

  it("maps a link made inside a folder to where it really goes", () => {
    const base = "/dashboard/local";
    // An ordinary route stays inside the folder.
    expect(folderModeOutgoingPath("/dashboard/local/f/sales/doc/plan", base, "sales")).toBe(
      "/dashboard/local/f/sales/doc/plan",
    );
    // The folder's own page is the folder mode root.
    expect(folderModeOutgoingPath("/dashboard/local/f/sales/folder/sales?x=1", base, "sales")).toBe(
      "/dashboard/local/f/sales?x=1",
    );
    // A pasted folder mode link switches folder instead of nesting it.
    expect(folderModeOutgoingPath("/dashboard/local/f/sales/f/crm/doc/plan", base, "sales")).toBe(
      "/dashboard/local/f/crm/doc/plan",
    );
    expect(folderModeOutgoingPath("/dashboard/local/f/sales/f/crm?tab=1#top", base, "sales")).toBe(
      "/dashboard/local/f/crm?tab=1#top",
    );
    expect(folderModeOutgoingPath("/dashboard/local/f/sales/f/sales/doc/x", base, "sales")).toBe(
      "/dashboard/local/f/sales/doc/x",
    );
    // Anything outside the folder's base is left alone.
    expect(folderModeOutgoingPath("/dashboard/local/doc/plan", base, "sales")).toBe(
      "/dashboard/local/doc/plan",
    );
    expect(folderModeOutgoingPath("/dashboard/local/f/sales-kit/doc/a", base, "sales")).toBe(
      "/dashboard/local/f/sales-kit/doc/a",
    );
  });

  it("never nests a host navigation that already names a folder", () => {
    expect(keepFolderMode("/f/sales/doc/a", "/f/crm/doc/b")).toBe("/f/crm/doc/b");
    expect(keepFolderMode("/f/sales/doc/a", "/doc/b")).toBe("/f/sales/doc/b");
  });

  it("matches the folder base the way wouter does", () => {
    expect(isUnderFolderModeBase("/d/f/sales", "/d/f/sales")).toBe(true);
    expect(isUnderFolderModeBase("/D/f/sales/doc/a", "/d/f/sales")).toBe(true);
    expect(isUnderFolderModeBase("/d/f/sales?x", "/d/f/sales")).toBe(true);
    expect(isUnderFolderModeBase("/d/f/salesforce", "/d/f/sales")).toBe(false);
  });
});
