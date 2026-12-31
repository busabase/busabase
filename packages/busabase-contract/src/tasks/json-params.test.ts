import { describe, expect, it } from "vitest";
import { z } from "zod";
import { viewFilterOperatorSchema, viewFilterSchema } from "../domains/base/contract/view-schemas";
import { BUSABASE_TASKS } from "./index";
import { type TaskParam, taskInputSchema, taskMcpInputSchema } from "./types";

const jsonParams = BUSABASE_TASKS.flatMap((task) =>
  task.params
    .filter((param: TaskParam) => param.kind === "json")
    .map((param: TaskParam) => ({ task, param })),
);

const task = (name: string) => {
  const found = BUSABASE_TASKS.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no task named ${name}`);
  return found;
};

describe("json task params", () => {
  it.each(
    jsonParams.map(
      ({ task: owner, param }) => [`${owner.name}.${param.name}`, owner, param] as const,
    ),
  )("%s tells an MCP client its type", (_label, owner, param) => {
    const schema = z.toJSONSchema(taskInputSchema(owner.params, { omitCliOnly: true }), {
      io: "input",
    }) as { properties: Record<string, { type?: string }> };

    expect(param.jsonType).toBeDefined();
    expect(schema.properties[param.name]?.type).toBe(param.jsonType);
  });

  it("accepts the values an agent sends, and refuses the same value as a string", () => {
    const change = taskInputSchema(task("record_change_request").params);
    const update = { recordId: "rec_1", operation: "update", fields: { status: "published" } };
    expect(change.parse(update)).toEqual(update);
    expect(change.safeParse({ ...update, fields: '{"status":"published"}' }).success).toBe(false);

    // A string here used to be dropped, so the query answered with every record.
    const query = taskInputSchema(task("record_query").params);
    const filters = [{ fieldId: "fld_1", operator: "is", value: "published" }];
    expect(query.parse({ baseId: "bas_1", filters })).toMatchObject({ filters });
    expect(query.safeParse({ baseId: "bas_1", filters: JSON.stringify(filters) }).success).toBe(
      false,
    );
  });
});

describe("arguments a task does not know", () => {
  const reads = BUSABASE_TASKS.filter((candidate) => candidate.annotations.readOnly);
  const writes = BUSABASE_TASKS.filter((candidate) => !candidate.annotations.readOnly);
  const message = (name: string, input: unknown) =>
    taskMcpInputSchema(task(name))
      .safeParse(input)
      .error?.issues.map((issue) => issue.message)
      .join("; ");

  // `filter` used to be dropped, and the answer was every record of the Base.
  it("names the wrong argument and the ones that exist", () => {
    expect(message("record_query", { baseId: "bas_1", filter: "{}" })).toMatch(
      /Unknown argument `filter`\. This tool takes: baseId, limit, cursor, filters,/,
    );
    expect(message("node_file_read", { nodeId: "nod_1", path: "SKILL.md" })).toContain(
      "Unknown argument `path`. This tool takes: kind, nodeId, filePath",
    );
  });

  it.each(reads.map((read) => [read.name, read] as const))("%s refuses one", (_name, read) => {
    const issues = taskMcpInputSchema(read).safeParse({ notAnArgument: 1 }).error?.issues;
    expect(issues?.some((issue) => issue.code === "unrecognized_keys")).toBe(true);
  });

  // Buda relays every Busabase write with both merge flags set.
  it.each(writes.map((write) => [write.name, write] as const))(
    "%s still lets a host add merge flags",
    (_name, write) => {
      const flags = { requireReview: true, autoMerge: false };
      const issues = taskMcpInputSchema(write).safeParse(flags).error?.issues ?? [];
      expect(issues.filter((issue) => issue.code === "unrecognized_keys")).toEqual([]);
    },
  );

  it("record_query spells out a filter that works", () => {
    const filters = task("record_query").params.find(({ name }) => name === "filters");
    const description = filters?.description ?? "";
    const example = JSON.parse(description.match(/\[\{.*?\}\]/)?.[0] ?? "[]");
    expect(viewFilterSchema.array().min(1).safeParse(example).success).toBe(true);
    for (const operator of viewFilterOperatorSchema.options)
      expect(description).toContain(operator);
  });
});
