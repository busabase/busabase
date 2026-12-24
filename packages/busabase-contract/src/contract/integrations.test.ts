import { describe, expect, it } from "vitest";
import {
  closeToolNames,
  type IntegrationToolVO,
  ListIntegrationToolsInputSchema,
  missingToolMessage,
  selectIntegrationTools,
  summarizeToolDescription,
} from "./integrations";

const tool = (name: string, description: string | null = null): IntegrationToolVO => ({
  name,
  description,
  inputSchema: { type: "object", properties: { id: { type: "string" } } },
  readOnly: true,
});

const tools = [
  tool("list_issues", "List issues in a team.\nSupports filters by state and assignee."),
  tool("get_issue", "Get one issue."),
  tool("create_issue", "  \n  Create an issue.\nMore detail."),
  tool("list_projects", null),
];

describe("selectIntegrationTools", () => {
  it("keeps every tool in full by default, for older callers that read inputSchema", () => {
    const result = selectIntegrationTools(tools, {});
    expect(result).toMatchObject({ missing: false, total: 4 });
    if (result.missing) throw new Error("unexpected");
    expect(result.tools).toEqual(tools);
  });

  it("returns one named tool in full", () => {
    const result = selectIntegrationTools(tools, { tool: "get_issue", detail: "summary" });
    if (result.missing) throw new Error("unexpected");
    expect(result.tools).toEqual([tools[1]]);
    expect(result.total).toBe(4);
  });

  it("summarizes: name and first description line, no input schema", () => {
    const result = selectIntegrationTools(tools, { detail: "summary" });
    if (result.missing) throw new Error("unexpected");
    expect(result.tools).toEqual([
      { name: "list_issues", description: "List issues in a team.", readOnly: true },
      { name: "get_issue", description: "Get one issue.", readOnly: true },
      { name: "create_issue", description: "Create an issue.", readOnly: true },
      { name: "list_projects", description: null, readOnly: true },
    ]);
    expect(result.tools.some((entry) => "inputSchema" in entry)).toBe(false);
  });

  it("names the closest tools when the one asked for does not exist", () => {
    const result = selectIntegrationTools(tools, { tool: "list_issue" });
    expect(result.missing).toBe(true);
    if (!result.missing) throw new Error("unexpected");
    expect(result.closeNames[0]).toBe("list_issues");
    expect(missingToolMessage("Linear", "list_issue", result.closeNames)).toContain(
      'Linear has no tool named "list_issue". Closest: "list_issues"',
    );
  });
});

describe("closeToolNames", () => {
  it("never answers with unrelated names", () => {
    expect(
      closeToolNames(
        "send_invoice",
        tools.map((entry) => entry.name),
      ),
    ).toEqual([]);
  });

  it("finds a shared word", () => {
    expect(
      closeToolNames(
        "search_projects",
        tools.map((entry) => entry.name),
      ),
    ).toEqual(["list_projects"]);
  });
});

describe("summarizeToolDescription", () => {
  it("is null for an empty description", () => {
    expect(summarizeToolDescription(" \n ")).toBeNull();
    expect(summarizeToolDescription(null)).toBeNull();
  });
});

describe("ListIntegrationToolsInputSchema", () => {
  it("keeps tool and detail optional, so the old request shape still parses", () => {
    expect(ListIntegrationToolsInputSchema.parse({ slug: "Linear" })).toEqual({ slug: "linear" });
    expect(() =>
      ListIntegrationToolsInputSchema.parse({ slug: "linear", detail: "everything" }),
    ).toThrow();
  });
});
