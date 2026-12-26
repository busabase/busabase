// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { BaseFieldVO, RecordVO } from "busabase-contract/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { DashboardOrpcProvider } from "../orpc-context";
import { DashboardVisitorProvider } from "../visitor-context";

const uploadFile = vi.fn();
vi.mock("wouter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("wouter")>()),
  useLocation: () => ["/base/clients", vi.fn()],
  useSearch: () => "",
}));
vi.mock("../hooks/use-attachment-upload", () => ({ useAttachmentUpload: () => uploadFile }));
vi.mock("../hooks/use-node-agent-prompts", () => ({
  useNodeAgentPrompts: () => ({ scenarios: [], capabilities: [], customPrompts: [] }),
}));
vi.mock("./agent-prompts-view", () => ({
  AgentPromptsView: ({ focusPrompt }: { focusPrompt?: { key: string } | null }) => (
    <div data-focus={focusPrompt?.key ?? ""} data-testid="prompts-view" />
  ),
}));
vi.mock("./lazy-streamdown", () => ({
  LazyStreamdown: ({ children }: { children: string }) => <div>{children}</div>,
}));

const { SkillCellValue } = await import("./skill-cell");
const { SubmitPermissionProvider } = await import("./split-submit-button");
// Load what the cell imports on demand, so a test waits on the view and not on a module.
await import("./skill-cell-view");
await import("busabase-package/frontmatter");

/** File text by asset id: the content route is addressed by it. */
const TEXT: Record<string, string> = {
  skill: "---\nname: acme-delivery\ndescription: Deliver Acme.\n---\n\nStep one",
  readme: "<h1>Acme delivery</h1><script>window.ran = true</script>",
  check: "- first check",
};
const ref = (id: string, path: string, mimeType: string) => ({
  id,
  assetId: id,
  attachmentId: `att_${id}`,
  url: `/files/${id}`,
  fileName: path.split("/").pop() ?? path,
  mimeType,
  size: 12,
  path,
});
const FILES = [
  ref("skill", "SKILL.md", "text/markdown"),
  ref("readme", "README.html", "text/html"),
  ref("check", "references/check.md", "text/markdown"),
];

const field = {
  id: "fld_1",
  slug: "playbook",
  name: "Playbook",
  type: "skill",
  options: {},
} as unknown as BaseFieldVO;

const title = { id: "fld_0", slug: "title", name: "Title", type: "text", options: {} };

const makeRecord = (playbook: unknown, headCommitId = "cmt_1") =>
  ({
    id: "rec_1",
    status: "active",
    headCommitId,
    createdAt: "2026-12-26T00:00:00.000Z",
    updatedAt: "2026-12-26T00:00:00.000Z",
    base: {
      id: "bse_1",
      nodeId: "nod_1",
      slug: "clients",
      name: "Clients",
      fields: [title, field],
    },
    headCommit: { payload: { title: "Acme", playbook } },
  }) as unknown as RecordVO;

const changeRequest = vi.fn();
let stored: RecordVO;

const orpc = {
  records: {
    key: () => ["records"],
    get: {
      call: async () => stored,
      queryOptions: () => ({ queryKey: ["records", "get"], queryFn: async () => stored }),
    },
    changeRequest: { call: changeRequest },
  },
  changeRequests: { key: () => ["change-requests"] },
  assets: { list: { key: () => ["assets"] } },
  nodes: {
    get: { queryOptions: () => ({ queryKey: ["node"], queryFn: async () => null }) },
  },
  fileTrees: {
    readFile: { queryOptions: () => ({ queryKey: ["node-file"], queryFn: vi.fn() }) },
    previewConfig: { queryOptions: () => ({ queryKey: ["preview"], queryFn: async () => null }) },
    createChangeRequest: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
    preparePreview: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
  },
} as unknown as BusabaseQueryUtils;

const renderCell = (
  value: unknown,
  {
    level = "write",
    visitor = "member",
  }: { level?: "read" | "write"; visitor?: "member" | "anonymous" } = {},
) => {
  stored = makeRecord(value);
  return render(
    <CoreI18nProvider locale="en">
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <DashboardVisitorProvider visitorKind={visitor}>
          <SubmitPermissionProvider permissionLevel={level}>
            <DashboardOrpcProvider orpc={orpc}>
              <SkillCellValue field={field} offerStart record={stored} value={value} />
            </DashboardOrpcProvider>
          </SubmitPermissionProvider>
        </DashboardVisitorProvider>
      </QueryClientProvider>
    </CoreI18nProvider>,
  );
};

const openCell = async () => {
  fireEvent.click(await screen.findByTestId("skill-cell-trigger"));
  return screen.findByTestId("skill-cell-dialog");
};

const editCheckFile = async () => {
  const dialog = await openCell();
  fireEvent.click(await within(dialog).findByRole("tab", { name: "Files" }));
  fireEvent.click(await within(dialog).findByText("check.md"));
  fireEvent.click(await within(dialog).findByRole("button", { name: "Edit" }));
  fireEvent.change(await within(dialog).findByRole("textbox"), {
    target: { value: "- first check\n- second check" },
  });
  return dialog;
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const text = TEXT[Object.keys(TEXT).find((id) => url.split("/").includes(id)) ?? ""];
      return new Response(text ?? "", { status: text ? 200 : 404 });
    }),
  );
  uploadFile.mockResolvedValue({ ...ref("check2", "check.md", "text/markdown"), path: undefined });
  changeRequest.mockResolvedValue({ id: "crq_1", materialized: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("skill cell", () => {
  it("shows the skill's own name and description, and opens on its README without scripts", async () => {
    renderCell(FILES);
    expect(await screen.findByText("acme-delivery")).toBeTruthy();
    expect(screen.getByText("Deliver Acme.")).toBeTruthy();
    const dialog = await openCell();
    const tabs = await within(dialog).findAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Overview", "Agent prompts", "Files"]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    const frame = await waitFor(() => {
      const found = dialog.querySelector("iframe");
      if (!found) throw new Error("no README frame yet");
      return found;
    });
    expect(frame.getAttribute("sandbox") ?? "").not.toContain("allow-scripts");
  });

  it("saves an edit by replacing that one file and keeping the rest", async () => {
    renderCell(FILES);
    const dialog = await editCheckFile();
    fireEvent.click(within(dialog).getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(changeRequest).toHaveBeenCalledTimes(1));
    const [input] = changeRequest.mock.calls[0] ?? [];
    expect(input).toMatchObject({ recordId: "rec_1", baseCommitId: "cmt_1", autoMerge: true });
    expect(
      input.fields.playbook.map((file: { assetId: string; path: string }) => [
        file.assetId,
        file.path,
      ]),
    ).toEqual([
      ["skill", "SKILL.md"],
      ["readme", "README.html"],
      ["check2", "references/check.md"],
    ]);
  });

  it("refuses to save over a file someone else changed meanwhile", async () => {
    renderCell(FILES);
    const dialog = await editCheckFile();
    stored = makeRecord(
      [FILES[0], FILES[1], ref("theirs", "references/check.md", "text/markdown")],
      "cmt_2",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: /^Save/ }));
    expect(await within(dialog).findByText(/someone else changed/i)).toBeTruthy();
    expect(changeRequest).not.toHaveBeenCalled();
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it("offers an empty cell only to someone who can fill it", async () => {
    renderCell([], { level: "read" });
    expect(screen.queryByTestId("skill-cell-trigger")).toBeNull();
    cleanup();
    renderCell([], { visitor: "anonymous" });
    expect(screen.queryByTestId("skill-cell-trigger")).toBeNull();
    cleanup();

    renderCell([]);
    const dialog = await openCell();
    const empty = await within(dialog).findByTestId("skill-cell-empty");
    fireEvent.click(within(empty).getAllByRole("button")[0] as HTMLElement);
    expect((await within(dialog).findByTestId("prompts-view")).dataset.focus).toBe(
      "skill-cell-write",
    );
  });
});
