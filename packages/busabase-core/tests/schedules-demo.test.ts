/**
 * The demo router answers `schedules.*` from the seeded workflows: a list read
 * off their graphs, and a clear refusal for every change. The seed has no
 * scheduled workflow, so one is added to the demo store's node listing here.
 */
import { createRouterClient, ORPCError } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import { buildScheduleWorkflow } from "../src/domains/workflow/utils/schedule-graph";

const scheduled = buildScheduleWorkflow({
  name: "Morning brief",
  schedule: { unit: "days", at: "08:30", timezone: "Asia/Shanghai" },
  action: { kind: "agent", agentSlug: "claude-acp", prompt: "Write the brief." },
});

vi.mock("../src/logic/demo-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/logic/demo-store")>();
  const node = {
    id: "nod_demo_schedule",
    parentId: "nod_demo_folder",
    type: "workflow" as const,
    slug: "morning-brief",
    name: "Morning brief",
  };
  const folder = {
    ...node,
    id: "nod_demo_folder",
    parentId: null,
    type: "folder" as const,
    name: "Ops",
  };
  return {
    ...actual,
    demoListNodeSummaries: (types: readonly string[]) => [
      ...actual.demoListNodeSummaries(types),
      ...[folder, node].filter((entry) => types.includes(entry.type)),
    ],
    demoGetNodeDetail: (nodeId: string, type?: string) =>
      nodeId === node.id
        ? { type: "workflow", node, document: scheduled }
        : actual.demoGetNodeDetail(nodeId, type),
  };
});

const { busabaseDemoRouter } = await import("../src/router-demo");

describe("schedules (demo mode)", () => {
  const client = createRouterClient(busabaseDemoRouter);

  it("lists a seeded scheduled workflow, on and read-only", async () => {
    const { items } = await client.schedules.list();
    expect(items).toEqual([
      expect.objectContaining({
        workflowNodeId: "nod_demo_schedule",
        parentName: "Ops",
        triggerNodeId: "schedule",
        paused: false,
        simple: true,
        action: expect.objectContaining({ kind: "agent", agentSlug: "claude-acp" }),
        canEdit: false,
        lastRun: null,
      }),
    ]);
    expect(Date.parse(items[0]?.nextRunAt ?? "")).toBeGreaterThan(Date.now());
  });

  it("refuses every change with the demo's own message", async () => {
    const calls = [
      () =>
        client.schedules.create({
          name: "x",
          schedule: {},
          action: { kind: "function", code: "return 1" },
        }),
      () => client.schedules.update({ nodeId: "nod_demo_schedule", name: "y" }),
      () => client.schedules.pause({ nodeId: "nod_demo_schedule" }),
      () => client.schedules.resume({ nodeId: "nod_demo_schedule" }),
    ];
    for (const call of calls) {
      const error = await call().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ORPCError);
      expect((error as ORPCError<string, unknown>).message).toContain(
        "disabled in the Busabase demo",
      );
    }
  });
});
