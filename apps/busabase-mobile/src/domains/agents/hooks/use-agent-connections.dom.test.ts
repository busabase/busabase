// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useAgentName } from "./use-agent-connections";

const list = vi.hoisted(() => vi.fn());

vi.mock("~/i18n", () => ({ useI18n: () => ({ t: { agents: { title: "智能体" } } }) }));
vi.mock("~/api/use-busabase-orpc", () => ({
  useBusabaseOrpc: () => ({
    orpc: {
      agents: {
        connections: {
          list: { queryOptions: (options: unknown) => ({ queryKey: [options], queryFn: list }) },
        },
      },
    },
  }),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

it.each([
  ["buda:helper", "小助手"],
  ["buda:removed", "buda:removed"],
])("names %s on a page that was opened without the list of agents", async (slug, name) => {
  let answer: (agents: unknown[]) => void = () => {};
  list.mockReturnValue(
    new Promise((done) => {
      answer = done;
    }),
  );
  const Name = () => useAgentName(slug);
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Name)),
    ),
  );
  // Never its slug while the answer is on its way.
  expect(host.textContent).toBe("智能体");
  await act(async () => {
    answer([{ slug: "buda:helper", agentName: "小助手" }]);
    await new Promise((done) => setTimeout(done, 20));
  });
  expect(host.textContent).toBe(name);
  await act(async () => root.unmount());
});
