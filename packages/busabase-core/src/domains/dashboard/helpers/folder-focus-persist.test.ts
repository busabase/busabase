import { describe, expect, it } from "vitest";
import { decideFolderFocusPersist } from "./folder-focus-persist";

const neverChose = { focusFolderId: null, chosen: false };

describe("decideFolderFocusPersist", () => {
  it("does not save the space default the landing redirect opened", () => {
    // A new member opens the space and lands in the default folder. Saving it
    // would flip `chosen` and freeze them there after the default changes.
    expect(
      decideFolderFocusPersist({
        focusFolderId: "sales",
        handledFolderId: null,
        state: neverChose,
        landedDefaultFolderId: "sales",
      }),
    ).toBe("skip");
  });

  it("saves a folder the person entered themselves", () => {
    expect(
      decideFolderFocusPersist({
        focusFolderId: "crm",
        handledFolderId: null,
        state: neverChose,
        landedDefaultFolderId: null,
      }),
    ).toBe("persist");
    // Moving on from the default folder to another one is a choice too.
    expect(
      decideFolderFocusPersist({
        focusFolderId: "crm",
        handledFolderId: "sales",
        state: neverChose,
        landedDefaultFolderId: "sales",
      }),
    ).toBe("persist");
  });

  it("does not save again the folder the server already has as the choice", () => {
    expect(
      decideFolderFocusPersist({
        focusFolderId: "sales",
        handledFolderId: null,
        state: { focusFolderId: "sales", chosen: true },
        landedDefaultFolderId: null,
      }),
    ).toBe("skip");
  });

  it("waits for the server's state before deciding, and saves when it is unavailable", () => {
    expect(
      decideFolderFocusPersist({
        focusFolderId: "sales",
        handledFolderId: null,
        state: undefined,
        landedDefaultFolderId: null,
      }),
    ).toBe("wait");
    expect(
      decideFolderFocusPersist({
        focusFolderId: "sales",
        handledFolderId: null,
        state: null,
        landedDefaultFolderId: null,
      }),
    ).toBe("persist");
  });

  it("has nothing to decide outside a folder or for a folder already handled", () => {
    const base = { state: neverChose, landedDefaultFolderId: null };
    expect(decideFolderFocusPersist({ ...base, focusFolderId: null, handledFolderId: null })).toBe(
      "none",
    );
    expect(
      decideFolderFocusPersist({ ...base, focusFolderId: "sales", handledFolderId: "sales" }),
    ).toBe("none");
  });
});
