// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { CustomAgentPrompts } from "busabase-contract/contract/node-agent-prompt-schemas";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { useNodeAgentPrompts } from "./use-node-agent-prompts";

// Loaded on demand by the hook, so a test waits on the prompts and not on a module.
await import("../helpers/node-agent-prompts");

const NODE_PROMPTS: CustomAgentPrompts = [{ key: "base-job", label: "Base job", body: "Base." }];
const ACCEPT = { key: "accept", label: "Run acceptance", body: "Walk the list." };

const setup = () => {
  let column: CustomAgentPrompts | null = [ACCEPT];
  const nodeRead = vi.fn(async () => ({ nodeId: "nod_1", agentPrompts: NODE_PROMPTS }));
  const nodeWrite = vi.fn();
  const fieldRead = vi.fn(async () => ({ fieldId: "bsf_1", agentPrompts: column }));
  const fieldWrite = vi.fn(async (input: { agentPrompts: CustomAgentPrompts | null }) => {
    column = input.agentPrompts;
    return { fieldId: "bsf_1", agentPrompts: column };
  });
  const orpc = {
    nodes: {
      getAgentPrompts: { queryOptions: () => ({ queryKey: ["node"], queryFn: nodeRead }) },
      updateAgentPrompts: { call: nodeWrite },
    },
    bases: {
      getFieldAgentPrompts: { queryOptions: () => ({ queryKey: ["field"], queryFn: fieldRead }) },
      updateFieldAgentPrompts: { call: fieldWrite },
    },
  } as unknown as BusabaseQueryUtils;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <CoreI18nProvider locale="en">
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </CoreI18nProvider>
  );
  const cell = (recordId: string) =>
    renderHook(
      () =>
        useNodeAgentPrompts({
          nodeId: "nod_1",
          nodeName: "Clients",
          nodeType: "base",
          promptField: { baseId: "bse_1", fieldId: "bsf_1" },
          scope: {
            kind: "cell",
            fieldName: "Playbook",
            fieldSlug: "playbook",
            fieldType: "skill",
            recordId,
            recordTitle: recordId,
          },
          orpc,
        }),
      { wrapper },
    );
  return { cell, fieldWrite, nodeRead, nodeWrite };
};

const customOf = (result: { current: ReturnType<typeof useNodeAgentPrompts> }) =>
  result.current.scenarios.filter((prompt) => prompt.source === "custom-scenario");

describe("a skill cell's custom prompts", () => {
  afterEach(cleanup);

  it("reads and saves the column's list, never the Base's own", async () => {
    const { cell, fieldWrite, nodeRead, nodeWrite } = setup();
    const { result } = cell("rec_1");
    await waitFor(() => expect(customOf(result)).toHaveLength(1));
    expect(result.current.canSaveCustomPrompts).toBe(true);

    const added = { key: "update", label: "Update the steps", body: "Update SKILL.md." };
    await act(() => result.current.saveCustomPrompts([ACCEPT, added]));
    expect(fieldWrite).toHaveBeenCalledWith({
      baseId: "bse_1",
      fieldId: "bsf_1",
      agentPrompts: [ACCEPT, added],
    });
    await waitFor(() => expect(customOf(result)).toHaveLength(2));
    expect(nodeRead).not.toHaveBeenCalled();
    expect(nodeWrite).not.toHaveBeenCalled();
  });

  it("offers one record's new prompt on another record, aimed at that record", async () => {
    const { cell } = setup();
    const first = cell("rec_1");
    const second = cell("rec_2");
    await waitFor(() => expect(customOf(second.result)).toHaveLength(1));
    const added = { key: "update", label: "Update the steps", body: "Update SKILL.md." };
    await act(() => first.result.current.saveCustomPrompts([ACCEPT, added]));
    await waitFor(() => expect(customOf(second.result)).toHaveLength(2));
    for (const { body } of customOf(second.result)) {
      expect(body).toContain("rec_2");
      expect(body).not.toContain("rec_1");
    }
  });
});
