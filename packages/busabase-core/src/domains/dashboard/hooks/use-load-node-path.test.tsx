// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { NodeVO } from "busabase-contract/types";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useLazyNodeChildren } from "./use-lazy-node-children";
import { useLoadNodePath } from "./use-load-node-path";

afterEach(cleanup);

const node = (id: string, children: NodeVO[] = [], hasChildren = children.length > 0): NodeVO =>
  ({ id, type: "folder", children, hasChildren }) as unknown as NodeVO;

// root > f1 > f2 > f3 > f4 > f5 > leaf, served two levels at a time.
const base = [node("root", [node("f1", [node("f2", [], true)])])];
const answers: Record<string, NodeVO[]> = {
  f2: [node("f3", [node("f4", [], true)])],
  f4: [node("f5", [node("leaf")])],
};
const path = ["f1", "f2", "f3", "f4", "f5"];

const setup = () => {
  const pending = new Map<string, () => void>();
  const asked: string[] = [];
  const orpc = {
    nodes: {
      list: {
        queryOptions: ({ input }: { input: { parentId: string; depth: number } }) => ({
          queryKey: ["nodes", "list", input],
          queryFn: () => {
            asked.push(input.parentId);
            return new Promise<NodeVO[]>((resolve) => {
              pending.set(input.parentId, () => resolve(answers[input.parentId] ?? []));
            });
          },
        }),
      },
    },
  } as unknown as Pick<BusabaseQueryUtils, "nodes">;
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => {
      const tree = useLazyNodeChildren({ orpc, baseNodes: base });
      useLoadNodePath({ nodes: tree.nodes, path, onExpandNode: tree.onExpandNode });
      return tree;
    },
    { wrapper },
  );
  const answer = (id: string) => act(async () => pending.get(id)?.());
  return { result, asked, answer };
};

const idsInTree = (list: NodeVO[]): string[] =>
  list.flatMap((item) => [item.id, ...idsInTree(item.children)]);

describe("useLoadNodePath", () => {
  it("asks for every level of a deep path before the first one answers", async () => {
    const { asked } = setup();
    // Nothing has been answered: a level that waited for its parent is missing here.
    await waitFor(() => expect(asked).toEqual(["f2", "f4"]));
  });

  it.each([[["f2", "f4"]], [["f4", "f2"]]])(
    "builds the same tree, with no extra request, when they answer as %j",
    async (order) => {
      const { result, asked, answer } = setup();
      await waitFor(() => expect(asked).toHaveLength(2));
      for (const id of order) await answer(id);
      await waitFor(() =>
        expect(idsInTree(result.current.nodes)).toEqual(["root", ...path, "leaf"]),
      );
      expect(asked).toEqual(["f2", "f4"]);
    },
  );
});
