import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { getDb } from "../src/db";
import { busabaseBaseFields } from "../src/db/schema";
import { DEMO_BASES, DEMO_FOLDERS } from "../src/demo/dataset";
import { seedScenario } from "../src/logic/store";
import { busabaseRouter } from "../src/router";

it("persists colors and choice IDs through agent-style creation and field updates", async () => {
  const cwd = process.cwd();
  const dir = await mkdtemp(path.join(os.tmpdir(), "choice-colors-"));
  const storage = await mkdtemp(path.join(os.tmpdir(), "choice-storage-"));
  process.chdir(path.resolve(cwd, "../../apps/busabase"));
  process.env.PG_DATABASE_URL = `pglite://${dir}`;
  process.env.STORAGE_URL = `local:${storage}?base_url=/api/test/storage`;
  try {
    const client = createRouterClient(busabaseRouter);
    await seedScenario({ folders: DEMO_FOLDERS, bases: DEMO_BASES });
    const base = await client.bases.create({
      autoMerge: true,
      slug: "agent-colors",
      name: "Agent colors",
      fields: [
        { slug: "title", name: "Title", type: "text" },
        {
          slug: "status",
          name: "Status",
          type: "select",
          options: {
            choices: [
              { id: "a", name: "A" },
              { id: "b", name: "B", color: "rose" },
            ],
          },
        },
        {
          slug: "tags",
          name: "Tags",
          type: "multiselect",
          options: {
            choices: [
              { id: "x", name: "X" },
              { id: "custom", name: "Custom", color: "#99f6e4" },
            ],
          },
        },
      ],
    });
    const read = async () => await client.bases.get({ baseId: base.id });
    const loaded = await read();
    const status = loaded.fields.find((f) => f.slug === "status");
    if (!status?.options.choices) throw new Error("Expected status choices");
    expect(status.options.choices).toEqual([
      { id: "a", name: "A", color: "#93C5FD" },
      { id: "b", name: "B", color: "rose" },
    ]);
    expect(loaded.fields.find((f) => f.slug === "tags")?.options.choices).toEqual([
      { id: "x", name: "X", color: "#93C5FD" },
      { id: "custom", name: "Custom", color: "#99f6e4" },
    ]);
    await client.bases.fieldChangeRequest({
      autoMerge: true,
      operation: "update",
      baseId: base.id,
      fieldId: status.id,
      patch: { options: { choices: [...status.options.choices, { id: "c", name: "C" }] } },
    });
    expect((await read()).fields.find((f) => f.id === status.id)?.options.choices).toEqual([
      { id: "a", name: "A", color: "#93C5FD" },
      { id: "b", name: "B", color: "rose" },
      { id: "c", name: "C", color: "#FDBA74" },
    ]);

    // Simulate a legacy choice created before automatic coloring existed.
    await (await getDb())
      .update(busabaseBaseFields)
      .set({ options: { choices: [{ id: "legacy", name: "Legacy" }] } })
      .where(eq(busabaseBaseFields.id, status.id));
    await client.bases.fieldChangeRequest({
      autoMerge: true,
      operation: "update",
      baseId: base.id,
      fieldId: status.id,
      patch: {
        options: {
          choices: [
            { id: "legacy", name: "Legacy" },
            { id: "new", name: "New" },
          ],
        },
      },
    });
    const choices = (await read()).fields.find((f) => f.id === status.id)?.options.choices;
    expect(choices?.[0]).toEqual({ id: "legacy", name: "Legacy" });
    expect(choices?.[1]?.color).toBeTruthy();
  } finally {
    process.chdir(cwd);
    delete process.env.PG_DATABASE_URL;
    delete process.env.STORAGE_URL;
    await rm(dir, { recursive: true, force: true });
    await rm(storage, { recursive: true, force: true });
  }
});
