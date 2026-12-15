import { createRouterClient } from "@orpc/server";
import { describe, expect, it } from "vitest";
import { runWithBusabaseContext } from "../src/context";
import { guidesRouter } from "../src/domains/guides/router";

/**
 * The operating manual over REST.
 *
 * It used to exist only over MCP, so anything driving `/api/v1` — busabase-cli,
 * a script, a CI step — was told none of the approval-first rules an MCP client
 * receives on connect, and was then judged on whether it guessed them.
 *
 * This router is mounted by BOTH the self-hosted app and Cloud, which is why
 * the catalog is resolved per request: the two walkthroughs are onboarding
 * written around choosing a space, and the `workspace` reference must be built
 * with space targeting OFF on a single-workspace install or it teaches
 * `targetSpaceId`, an argument that server rejects.
 */
const client = createRouterClient(guidesRouter);

/** No `spaceId` in context is exactly how the open-source app runs. */
const selfHosted = <T>(fn: () => Promise<T>) => runWithBusabaseContext({}, fn);
const cloud = <T>(fn: () => Promise<T>) => runWithBusabaseContext({ spaceId: "org_1" }, fn);

describe("guides — self-hosted", () => {
  it("serves the references and withholds the space-shaped walkthroughs", async () => {
    const catalog = await selfHosted(() => client.list());
    expect(catalog.map((entry) => entry.topic)).toEqual(["workspace", "airapp", "skill-readme"]);
  });

  it("does not teach targetSpaceId, which this deployment rejects", async () => {
    const guide = await selfHosted(() => client.read({ topic: "workspace" }));
    expect(guide.content).not.toContain("targetSpaceId");
    expect(guide.content).not.toContain("--space-id");
    expect(guide.content).not.toContain("x-busabase-space");
    expect(guide.content).toContain("space_instructions_get");
    expect(guide.content).toContain("no space selector is needed");
    expect(guide.content.length).toBeGreaterThan(1000);
  });

  it("refuses a Cloud-only topic and names the ones it does serve", async () => {
    await expect(selfHosted(() => client.read({ topic: "setup" }))).rejects.toThrow(
      /Unknown guide topic "setup"\. Available: workspace, airapp, skill-readme\./,
    );
  });

  it("points at the other topics so one call is enough to keep going", async () => {
    const guide = await selfHosted(() => client.read({ topic: "airapp" }));
    expect(guide.otherTopics).toEqual(["workspace", "skill-readme"]);
    expect(guide.kind).toBe("reference");
  });
});

describe("guides — Cloud", () => {
  it("also serves the two guided walkthroughs", async () => {
    const catalog = await cloud(() => client.list());
    expect(catalog.map((entry) => entry.topic)).toEqual([
      "workspace",
      "airapp",
      "setup",
      "create-app",
      "skill-readme",
    ]);
    expect(catalog.find((entry) => entry.topic === "setup")?.kind).toBe("walkthrough");
  });

  it("keeps the space-targeting section the self-hosted build strips", async () => {
    const guide = await cloud(() => client.read({ topic: "workspace" }));
    expect(guide.content).toContain("targetSpaceId");
  });
});

describe("guides — skill-readme", () => {
  it("is served on both deployments with a complete, self-contained template", async () => {
    for (const run of [selfHosted, cloud]) {
      const guide = await run(() => client.read({ topic: "skill-readme" }));
      expect(guide.kind).toBe("reference");
      expect(guide.content).toContain("README.html");
      expect(guide.content).toMatch(/swimlane/i);
      const html = guide.content.slice(guide.content.indexOf("```html"));
      expect(html).toContain("<!doctype html>");
      expect(html).toContain("</html>");
      // The page must render offline and inside the sandbox: nothing fetched.
      expect(html).not.toMatch(/<script[^>]*\bsrc=|<link[^>]*stylesheet|@import/i);
    }
  });
});

describe("guides — the catalog is answerable without fetching every document", () => {
  it("carries a summary per topic", async () => {
    for (const entry of await selfHosted(() => client.list())) {
      expect(entry.summary.length).toBeGreaterThan(20);
      expect(entry.title.length).toBeGreaterThan(0);
    }
  });
});
