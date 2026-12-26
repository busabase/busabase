import { parseWorkflowDocument } from "busabase-contract/domains/rich-node/types";
import { ScheduleActionSchema } from "busabase-contract/domains/workflow/schedules";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  buildScheduleWorkflow,
  readScheduleWorkflow,
  SCHEDULE_FUNCTION_TIMEOUT_MS,
  ScheduleGraphError,
} from "./schedule-graph";

const daily = { unit: "days" as const, at: "08:30", timezone: "Asia/Shanghai" };

const agentAction = {
  kind: "agent" as const,
  agentSlug: "claude-acp",
  prompt: "Summarise yesterday's new leads.",
};

const saveResult = { baseId: "bas_reports", titleField: "title", replyField: "summary" };

describe("buildScheduleWorkflow", () => {
  it("builds schedule → agent → save → end with stable ids, formulas, and event-mode settings", () => {
    const document = buildScheduleWorkflow({
      name: "Morning brief",
      schedule: daily,
      action: agentAction,
      saveResult,
    });

    expect(document.nodes.map((node) => [node.id, node.kind])).toEqual([
      ["schedule", "trigger"],
      ["do", "agent"],
      ["save", "action"],
      ["end", "end"],
    ]);
    expect(document.edges.map((edge) => [edge.source, edge.target])).toEqual([
      ["schedule", "do"],
      ["do", "save"],
      ["save", "end"],
    ]);
    const [trigger, step, save] = document.nodes;
    expect(trigger).toMatchObject({
      eventName: "schedule",
      schedule: { unit: "days", at: "08:30", timezone: "Asia/Shanghai", every: 1, weekday: 1 },
    });
    expect(step).toMatchObject({
      label: "Morning brief",
      agentSlug: "claude-acp",
      prompt: "Summarise yesterday's new leads.",
      access: "changeRequest",
      keepInternal: true,
    });
    expect(save).toMatchObject({
      actionName: "create_record",
      baseId: "bas_reports",
      fields: { title: "=steps.do.title", summary: "=steps.do.reply" },
    });
    expect(document.settings).toEqual({
      executionMode: "event",
      concurrency: 1,
      timeoutMs: 30_000,
      errorPolicy: "stop",
    });
    // The document survives the same parse the server applies on read.
    expect(parseWorkflowDocument(JSON.parse(JSON.stringify(document)))).toEqual(document);
  });

  it("lays every node out at its own position, left to right", () => {
    const document = buildScheduleWorkflow({
      name: "Brief",
      schedule: daily,
      action: agentAction,
      saveResult,
    });
    const positions = document.nodes.map((node) => `${node.position.x},${node.position.y}`);
    expect(new Set(positions).size).toBe(document.nodes.length);
    const xs = document.nodes.map((node) => node.position.x);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
  });

  it("gives a server-side function the longest timeout and keeps its code in the step", () => {
    const document = buildScheduleWorkflow({
      name: "Tidy",
      schedule: { unit: "hours", every: 6 },
      action: { kind: "function", code: "return { ok: true };" },
    });
    expect(document.nodes.map((node) => node.kind)).toEqual(["trigger", "function", "end"]);
    expect(document.nodes[1]).toMatchObject({
      code: "return { ok: true };",
      runIn: "server",
      webhookRuleId: "",
      functionName: "",
    });
    expect(document.settings.timeoutMs).toBe(SCHEDULE_FUNCTION_TIMEOUT_MS);
  });

  it("refuses to save the result of a step that is not an agent", () => {
    expect(() =>
      buildScheduleWorkflow({
        name: "Ping",
        schedule: daily,
        action: { kind: "webhook", url: "https://example.com/hook" },
        saveResult,
      }),
    ).toThrow(ScheduleGraphError);
  });

  it("refuses a save whose title and answer go to the same field", () => {
    expect(() =>
      buildScheduleWorkflow({
        name: "Brief",
        schedule: daily,
        action: agentAction,
        saveResult: { baseId: "bas_reports", titleField: "body", replyField: "body" },
      }),
    ).toThrow(ScheduleGraphError);
  });

  it("keeps the ids, labels and pause state of the graph it replaces", () => {
    const original = buildScheduleWorkflow({
      name: "Brief",
      schedule: daily,
      action: agentAction,
    });
    const renamedIds = {
      ...original,
      nodes: original.nodes.map((node) =>
        node.kind === "agent" ? { ...node, id: "agent_1", description: "From the canvas" } : node,
      ),
      edges: original.edges.map((edge) => ({
        ...edge,
        source: edge.source === "do" ? "agent_1" : edge.source,
        target: edge.target === "do" ? "agent_1" : edge.target,
      })),
      settings: { ...original.settings, executionMode: "manual" as const, concurrency: 3 },
    };
    const edited = buildScheduleWorkflow({
      name: "Evening brief",
      schedule: { ...daily, at: "18:00" },
      action: { ...agentAction, prompt: "Summarise today." },
      saveResult,
      existing: renamedIds,
    });
    expect(edited.nodes.map((node) => node.id)).toEqual(["schedule", "agent_1", "save", "end"]);
    expect(edited.nodes[1]).toMatchObject({
      label: "Evening brief",
      description: "From the canvas",
    });
    expect(edited.nodes[2]).toMatchObject({
      fields: { title: "=steps.agent_1.title", summary: "=steps.agent_1.reply" },
    });
    expect(edited.settings).toMatchObject({ executionMode: "manual", concurrency: 3 });
    expect(readScheduleWorkflow(edited)).toMatchObject({
      simple: true,
      saveResult,
      schedule: expect.objectContaining({ at: "18:00" }),
    });
  });

  it("names the steps around the schedule's own in the reader's language, keeping names on edit", () => {
    const stepLabels = { trigger: "定时", save: "保存结果", end: "结束" };
    const created = buildScheduleWorkflow({
      name: "晨会默读日报",
      schedule: daily,
      action: agentAction,
      stepLabels,
    });
    expect(created.nodes.map((node) => node.label)).toEqual(["定时", "晨会默读日报", "结束"]);
    expect(readScheduleWorkflow(created).simple).toBe(true);

    // Turning on saving later adds a save step under the new name; the others keep theirs.
    const edited = buildScheduleWorkflow({
      name: "晨会默读日报",
      schedule: daily,
      action: agentAction,
      saveResult,
      stepLabels: { trigger: "Schedule", save: "保存结果", end: "End" },
      existing: created,
    });
    expect(edited.nodes.map((node) => node.label)).toEqual([
      "定时",
      "晨会默读日报",
      "保存结果",
      "结束",
    ]);

    // Without names, English.
    const plain = buildScheduleWorkflow({
      name: "Brief",
      schedule: daily,
      action: agentAction,
      saveResult,
    });
    expect(plain.nodes.map((node) => node.label)).toEqual([
      "Schedule",
      "Brief",
      "Save the result",
      "End",
    ]);
  });

  it("refuses to rebuild over a graph that has grown past the simple shape", () => {
    const original = buildScheduleWorkflow({ name: "Brief", schedule: daily, action: agentAction });
    const grown = {
      ...original,
      nodes: [
        ...original.nodes,
        {
          id: "wait",
          kind: "wait" as const,
          position: { x: 0, y: 300 },
          label: "Wait",
          description: "",
          duration: 1,
          unit: "hours" as const,
        },
      ],
    };
    expect(() =>
      buildScheduleWorkflow({
        name: "Brief",
        schedule: daily,
        action: agentAction,
        existing: grown,
      }),
    ).toThrow(ScheduleGraphError);
  });
});

type ActionInput = z.input<typeof ScheduleActionSchema>;

const roundTrips: [string, ActionInput, typeof saveResult | null][] = [
  ["an agent step with a saved result", agentAction, saveResult],
  ["an agent step", { ...agentAction, skillNodeId: "nod_skill", session: "continue" }, null],
  [
    "a function in a sandbox",
    {
      kind: "function",
      code: "print('hi')",
      runIn: "sandbox",
      language: "python",
      packages: "requests",
      secrets: ["API_TOKEN"],
    },
    null,
  ],
  [
    "a signed webhook",
    {
      kind: "webhook",
      method: "PUT",
      url: "https://example.com/hook",
      headers: [{ name: "Authorization", value: "Bearer {{secrets.TOKEN}}" }],
      signingSecret: "test-secret-signing-0123456789",
    },
    null,
  ],
];

describe("readScheduleWorkflow", () => {
  it.each(roundTrips)("round-trips %s", (_label, action, save) => {
    const document = buildScheduleWorkflow({
      name: "Job",
      schedule: daily,
      action,
      saveResult: save,
    });
    const read = readScheduleWorkflow(parseWorkflowDocument(JSON.parse(JSON.stringify(document))));
    expect(read.simple).toBe(true);
    expect(read.triggerNodeIds).toEqual(["schedule"]);
    expect(read.stepCount).toBe(save ? 2 : 1);
    expect(read.saveResult).toEqual(save);
    expect(read.action).toEqual(ScheduleActionSchema.parse(action));
  });

  it("is not simple once a step was added on the canvas", () => {
    const document = buildScheduleWorkflow({ name: "Brief", schedule: daily, action: agentAction });
    const grown = {
      ...document,
      nodes: [
        ...document.nodes,
        {
          id: "check",
          kind: "condition" as const,
          position: { x: 280, y: 300 },
          label: "Check",
          description: "",
          expression: "true",
        },
      ],
      edges: [
        { id: "schedule-do", source: "schedule", target: "do", label: "", outcome: "default" },
        { id: "do-check", source: "do", target: "check", label: "", outcome: "default" },
        { id: "check-end", source: "check", target: "end", label: "", outcome: "true" },
      ],
    };
    expect(readScheduleWorkflow(grown)).toEqual({
      simple: false,
      triggerNodeIds: ["schedule"],
      action: null,
      saveResult: null,
      stepCount: 2,
      schedule: null,
    });
  });

  it("is not simple for a second trigger, a failure branch, a saved function rule, or edited formulas", () => {
    const base = buildScheduleWorkflow({
      name: "Brief",
      schedule: daily,
      action: agentAction,
      saveResult,
    });
    const secondTrigger = {
      ...base,
      nodes: [
        ...base.nodes,
        {
          id: "manual",
          kind: "trigger" as const,
          position: { x: 0, y: 300 },
          label: "Manual",
          description: "",
          eventName: "schedule",
          baseId: "",
        },
      ],
    };
    const result = readScheduleWorkflow(secondTrigger);
    expect(result.simple).toBe(false);
    expect(result.triggerNodeIds).toEqual(["schedule", "manual"]);

    const failureBranch = {
      ...base,
      edges: base.edges.map((edge) =>
        edge.source === "do" ? { ...edge, outcome: "error" } : edge,
      ),
    };
    expect(readScheduleWorkflow(failureBranch).simple).toBe(false);

    const editedFormula = {
      ...base,
      nodes: base.nodes.map((node) =>
        node.kind === "action"
          ? { ...node, fields: { title: "Daily", summary: "=steps.do.reply" } }
          : node,
      ),
    };
    expect(readScheduleWorkflow(editedFormula).simple).toBe(false);

    const savedRule = buildScheduleWorkflow({
      name: "Rule",
      schedule: daily,
      action: { kind: "function", code: "return 1" },
    });
    const usesRule = {
      ...savedRule,
      nodes: savedRule.nodes.map((node) =>
        node.kind === "function" ? { ...node, code: "", functionName: "nightly" } : node,
      ),
    };
    expect(readScheduleWorkflow(usesRule).simple).toBe(false);
  });

  it("is not simple for a record-event workflow and lists no schedule triggers", () => {
    const document = parseWorkflowDocument({
      version: 2,
      nodes: [
        {
          id: "t",
          kind: "trigger",
          position: { x: 0, y: 0 },
          label: "New lead",
          eventName: "record.created",
        },
        {
          id: "a",
          kind: "agent",
          position: { x: 280, y: 0 },
          label: "Ask",
          agentSlug: "claude-acp",
          prompt: "Hi",
        },
        { id: "e", kind: "end", position: { x: 560, y: 0 }, label: "End" },
      ],
      edges: [
        { id: "t-a", source: "t", target: "a" },
        { id: "a-e", source: "a", target: "e" },
      ],
    });
    expect(readScheduleWorkflow(document)).toMatchObject({
      simple: false,
      triggerNodeIds: [],
      action: null,
      stepCount: 1,
    });
  });

  it("is not simple for an agent step the form could not save (no prompt yet)", () => {
    const document = buildScheduleWorkflow({ name: "Brief", schedule: daily, action: agentAction });
    const empty = {
      ...document,
      nodes: document.nodes.map((node) => (node.kind === "agent" ? { ...node, prompt: "" } : node)),
    };
    expect(readScheduleWorkflow(empty)).toMatchObject({
      simple: false,
      action: null,
      stepCount: 1,
    });
  });
});
