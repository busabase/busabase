// @vitest-environment jsdom

/**
 * What somebody is told after "Move to Trash".
 *
 * The dialog asks for the change to land at once, which is a wish: in a space
 * where members only propose, the server answers with a request that waits. It
 * used to say "moved to Trash" and take the node out of the sidebar all the
 * same, so the person believed it was gone and nobody knew it was not.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast }));
vi.mock("wouter", () => ({ useLocation: () => ["/doc/plan", navigate], useSearch: () => "" }));

const { NodeDeleteDialog } = await import("./file-tree-browser");

const TREE_KEY = ["nodes", "list"];
const tree = [{ id: "nod_plan", name: "Plan", children: [] }];

const confirmDelete = async (status: "merged" | "in_review") => {
  const client = new QueryClient();
  client.setQueryData(TREE_KEY, tree);
  const key = (name: string) => ({ key: () => ["nodes", name] });
  const orpc = {
    nodes: {
      get: key("get"),
      resolveRouteState: key("route"),
      list: { key: () => TREE_KEY, queryOptions: () => ({ queryKey: TREE_KEY }) },
      createChangeRequest: {
        mutationOptions: () => ({ mutationFn: async () => ({ id: "crq_1", status }) }),
      },
    },
    forms: { getByNode: key("form") },
  } as unknown as BusabaseQueryUtils;
  const onDeleted = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <CoreI18nProvider locale="en">
      <QueryClientProvider client={client}>
        <NodeDeleteDialog
          nodeId="nod_plan"
          nodeName="Plan"
          nodeType="doc"
          onDeleted={onDeleted}
          onOpenChange={onOpenChange}
          open
          orpc={orpc}
        />
      </QueryClientProvider>
    </CoreI18nProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Move to Trash" }));
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  return { onDeleted, tree: client.getQueryData(TREE_KEY) };
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("NodeDeleteDialog", () => {
  it("says the delete waits for review, and leaves the node where it is", async () => {
    const result = await confirmDelete("in_review");
    expect(toast.success).toHaveBeenCalledExactlyOnceWith("Delete submitted for review");
    expect(result.tree).toEqual(tree);
    expect(result.onDeleted).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("says it is in the Trash once it is", async () => {
    const result = await confirmDelete("merged");
    expect(toast.success).toHaveBeenCalledExactlyOnceWith("Doc moved to Trash");
    expect(result.tree).toEqual([]);
    expect(result.onDeleted).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith("/");
  });
});
