import { describe, expect, it } from "vitest";
import type { FolderScope } from "../components/folder-mode-router";
import type { LoadedNode } from "../node-detail-registry";
import {
  agentContextNodeWithFolderFallback,
  agentContextReferenceKind,
  folderScopeContextNode,
} from "./folder-agent-context";

const scope: FolderScope = {
  id: "nod_sales_kit",
  slug: "sales-kit",
  name: "Sales Kit",
  icon: { type: "emoji", value: "💼" },
  nodeIds: new Set(["nod_doc"]),
};
const doc: LoadedNode = { id: "nod_doc", type: "doc", name: "Price list", slug: "price" };

describe("folder-agent-context", () => {
  it("turns the folder scope into a chip-ready folder node, icon included", () => {
    expect(folderScopeContextNode(scope)).toEqual({
      id: "nod_sales_kit",
      type: "folder",
      name: "Sales Kit",
      slug: "sales-kit",
      icon: { type: "emoji", value: "💼" },
    });
    expect(folderScopeContextNode(null)).toBeNull();
  });

  it("keeps the open node and falls back to the folder only when nothing is open", () => {
    expect(agentContextNodeWithFolderFallback(doc, scope)).toBe(doc);
    expect(agentContextNodeWithFolderFallback(null, scope)?.id).toBe("nod_sales_kit");
    expect(agentContextNodeWithFolderFallback(null, null)).toBeNull();
    expect(agentContextNodeWithFolderFallback(doc, null)).toBe(doc);
  });

  it("marks only the folder-mode folder itself as the work location", () => {
    expect(agentContextReferenceKind({ id: "nod_sales_kit", type: "folder" }, scope)).toBe(
      "location",
    );
    expect(agentContextReferenceKind(doc, scope)).toBe("reference");
    // Another folder (e.g. a subfolder that is open) is just a page reference.
    expect(agentContextReferenceKind({ id: "nod_other", type: "folder" }, scope)).toBe("reference");
    // Outside folder mode, nothing is a location.
    expect(agentContextReferenceKind({ id: "nod_sales_kit", type: "folder" }, null)).toBe(
      "reference",
    );
  });
});
