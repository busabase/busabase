import { listNodeTypes } from "busabase-contract/domains";
import { describe, expect, it } from "vitest";
import { matchAgentAddress, WORKSPACE_ADDRESSES } from "./agent-addresses";
import { getBusabaseDashboardRoutes } from "./domains/dashboard/routes";
import { parseWorkspacePath } from "./node-skill-url";
import { URL_LOCATOR_TABLE_MARKDOWN } from "./url-locator-rule";
import { buildWorkspaceGuideMarkdown } from "./workspace-guide";

const SPACE = "orgItALYE8bUNkvC4zz";
const match = (path: string) => matchAgentAddress(WORKSPACE_ADDRESSES, path);
/** `/base/:slug/:recordId` → a real-looking path. */
const example = (path: string) =>
  path.replace(/:(\w+)/g, (_, name: string) => (name === "viewId" ? "viw123" : `${name}1`));

describe("the list covers the workbench", () => {
  // A page missing here would leave an agent with an empty screen and nobody noticing.
  it.each([...getBusabaseDashboardRoutes(null).map(({ path }) => path), "/insights", "/spaces"])(
    "%s",
    (path) => {
      expect(match(example(path)), `add ${path} to WORKSPACE_ADDRESSES`).not.toBeNull();
    },
  );

  it("names every kind of page in the address table agents carry in their skill", () => {
    const starts = WORKSPACE_ADDRESSES.flatMap(({ id, paths }) =>
      id === "node" ? [] : paths.map((path) => path.split("/")[1]).filter(Boolean),
    );
    for (const start of new Set(starts)) {
      expect(URL_LOCATOR_TABLE_MARKDOWN, start).toMatch(new RegExp(`\\/${start}[\`/]`));
    }
  });

  it("has every id once, and no row that an earlier one hides", () => {
    const ids = WORKSPACE_ADDRESSES.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const address of WORKSPACE_ADDRESSES) {
      for (const path of address.paths) {
        const sample = path.replace(/:\w+=(\w+)/g, "$1123").replace(/:(\w+)/g, "$11");
        expect(match(sample)?.address.id, path).toBe(address.id);
      }
    }
  });
});

describe("what an address names", () => {
  it.each([
    ["/base/customers", "node", { nodeId: "customers" }],
    ["/base/customers/design", "node", { nodeId: "customers" }],
    ["/base/customers/viw123", "view", { nodeId: "customers", viewId: "viw123" }],
    ["/base/customers/rec123", "record", { nodeId: "customers", recordId: "rec123" }],
    ["/base/customers/rec123/edit", "record", { nodeId: "customers", recordId: "rec123" }],
    ["/inbox/crq1/opr1", "change-request", { changeRequestId: "crq1", operationId: "opr1" }],
    ["/inbox", "inbox", {}],
    ["/change-requests", "change-requests", {}],
    ["/change-requests/crq1", "change-request", { changeRequestId: "crq1" }],
    ["/comments", "comments", {}],
    ["/", "home", {}],
  ])("%s is %s", (path, id, params) => {
    expect(match(path)).toMatchObject({ address: { id }, params });
  });

  it.each(["/nonsense", "/base/a/b/c", "/doc/a/b", "/tasks/a/b"])("%s is nothing", (path) => {
    expect(match(path)).toBeNull();
  });
});

describe("every guide", () => {
  const paths = WORKSPACE_ADDRESSES.flatMap(({ paths: patterns }) =>
    patterns.map((path) => path.replace(/:\w+=(\w+)/g, "$1123").replace(/:(\w+)/g, "$11")),
  );
  it.each(paths)("%s reads as finished text", (path) => {
    const target = parseWorkspacePath(`/dashboard/${SPACE}${path}`, new URLSearchParams());
    if (!target) throw new Error(`${path} was not parsed`);
    for (const mode of ["cloud", "local"] as const) {
      const text = buildWorkspaceGuideMarkdown({
        site: "https://busabase.com",
        mode,
        target,
        plainAddress: true,
      });
      expect(text).not.toMatch(/undefined|null|\[object|\n{4}/);
      expect(text).toContain("npx --yes busabase-cli@latest ");
      expect(text).toContain("Ask before you set anything up");
      expect(text.includes(`--space-id ${SPACE}`)).toBe(mode === "cloud");
    }
  });

  it("knows every node type that has a page", () => {
    for (const { type, capabilities } of listNodeTypes()) {
      if (capabilities.hasDetail) expect(match(`/${type}/x`)?.address.id, type).toBe("node");
    }
  });
});
