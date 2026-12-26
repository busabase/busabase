import type { NodeVO } from "busabase-contract/types";
import { describe, expect, it, vi } from "vitest";
import { buildNavItem, type NavItemContext, type NavItemLabels } from "./dashboard-shell";

const labels: NavItemLabels = {
  newLabel: "New",
  openLabel: "Open",
  permissionsLabel: "Permissions",
  settingsLabel: "Settings",
  renameLabel: "Rename",
  favoriteAddLabel: "Add to Favorites",
  favoriteRemoveLabel: "Remove from Favorites",
  moveLabel: "Move to",
  agentPromptsLabel: "Agent prompts",
  copyForAgentLabel: "Copy for Agent",
  installSkillLabel: "Install in my agent",
  shareLabel: "Share",
  sharedMarkerLabel: "Shared",
  restrictedMarkerLabel: "Restricted",
  sharedViaAncestorMarkerLabel: "Shared via parent",
  deleteLabel: "Delete",
  enterFolderLabel: "Enter",
  setDefaultFolderLabel: "Set default",
  clearDefaultFolderLabel: "Clear default",
};

const node = (
  overrides: Partial<NodeVO> & Pick<NodeVO, "id" | "slug" | "name" | "type">,
): NodeVO => ({
  baseId: null,
  children: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  description: "",
  explicitVisibility: null,
  icon: null,
  metadata: {},
  parentId: null,
  position: 0,
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const deals = node({ id: "nod_deals", slug: "deals", name: "Deals", type: "folder" });
const pitch = node({ id: "nod_pitch", slug: "pitch", name: "Pitch", type: "doc" });
const salesKit = node({
  id: "nod_sales",
  slug: "sales-kit",
  name: "Sales Kit",
  type: "folder",
  children: [
    { ...deals, parentId: "nod_sales" },
    { ...pitch, parentId: "nod_sales" },
  ],
  hasChildren: true,
});

const context = (overrides: Partial<NavItemContext> = {}): NavItemContext => ({
  labels,
  canManageShareSettings: false,
  onCreateChild: vi.fn(),
  enterFolderHref: (folder) => `~/dashboard/local/f/${folder.slug}`,
  onEnterFolder: vi.fn(),
  ...overrides,
});

describe("member sidebar folder rows", () => {
  it("swap the hover + for Enter at every depth, and keep a single click on the folder page", () => {
    const [top] = buildNavItem(salesKit, context());
    const nested = top?.items?.find((item) => item.title === "Deals");

    for (const [row, slug] of [
      [top, "sales-kit"],
      [nested, "deals"],
    ] as const) {
      expect(row?.url).toBe(`/folder/${slug}`);
      expect(row?.rowAction).toMatchObject({
        title: "Enter",
        href: `~/dashboard/local/f/${slug}`,
      });
      expect(row?.onAddChild).toBeUndefined();
    }
  });

  it("enter folder mode on a double-click", () => {
    const onEnterFolder = vi.fn();
    const [top] = buildNavItem(salesKit, context({ onEnterFolder }));
    const nested = top?.items?.find((item) => item.title === "Deals");

    nested?.onRowDoubleClick?.();
    expect(onEnterFolder).toHaveBeenCalledWith("~/dashboard/local/f/deals");
  });

  it("offer Open, Enter, then New in the folder's ••• menu, and New creates inside it", () => {
    const onCreateChild = vi.fn();
    const [top] = buildNavItem(salesKit, context({ onCreateChild }));

    expect(top?.actions?.slice(0, 3).map((action) => action.title)).toEqual([
      "Open",
      "Enter",
      "New",
    ]);
    top?.actions?.find((action) => action.title === "New")?.onSelect?.();
    expect(onCreateChild).toHaveBeenCalledWith(salesKit);
  });

  it("keep the hover + where there is no folder mode to enter", () => {
    const onCreateChild = vi.fn();
    const [top] = buildNavItem(salesKit, context({ onCreateChild, enterFolderHref: undefined }));

    expect(top?.rowAction).toBeUndefined();
    expect(top?.onRowDoubleClick).toBeUndefined();
    top?.onAddChild?.();
    expect(onCreateChild).toHaveBeenCalledWith(salesKit);
  });

  it("leave non-folder rows without Enter", () => {
    const [row] = buildNavItem(pitch, context({ onOpenRename: vi.fn() }));

    expect(row?.rowAction).toBeUndefined();
    expect(row?.onRowDoubleClick).toBeUndefined();
    expect(row?.actions?.map((action) => action.title)).toEqual(["Rename"]);
  });
});

describe("Install in my agent", () => {
  const titles = (type: string, onInstallSkill?: () => void) =>
    buildNavItem(
      node({ id: "nod_x", slug: "x", name: "X", type }),
      context({ onInstallSkill, onOpenAgentPrompts: vi.fn(), onOpenSettings: vi.fn() }),
    )[0]?.actions?.map((action) => action.title);

  it("is on Skill rows, last of the agent actions, and on no other type", () => {
    expect(titles("skill", vi.fn())?.slice(0, 2)).toEqual(["Agent prompts", "Install in my agent"]);
    for (const type of ["doc", "base", "drive", "airapp", "folder"]) {
      expect(titles(type, vi.fn())).not.toContain("Install in my agent");
    }
  });
});
