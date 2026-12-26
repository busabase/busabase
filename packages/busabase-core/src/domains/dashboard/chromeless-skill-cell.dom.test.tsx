// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { createBusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { RecordVO } from "busabase-contract/types";
import { afterEach, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { BusabaseDashboard } from "./index";

await import("./components/skill-cell-view");

const now = "2026-12-26T00:00:00.000Z";
const field = { id: "fld_1", slug: "playbook", name: "Playbook", type: "skill", options: {} };
const title = { id: "fld_0", slug: "title", name: "Title", type: "text", options: {} };
const record = {
  id: "rec_1",
  baseId: "bse_1",
  status: "active",
  headCommitId: "cmt_1",
  createdAt: now,
  updatedAt: now,
  base: {
    id: "bse_1",
    nodeId: "nod_1",
    slug: "clients",
    name: "Clients",
    status: "active",
    fields: [title, field],
  },
  headCommit: {
    id: "cmt_1",
    createdAt: now,
    payload: {
      title: "Acme",
      playbook: [
        {
          id: "att_1",
          assetId: "ast_1",
          attachmentId: "att_1",
          fileName: "SKILL.md",
          mimeType: "text/markdown",
          path: "SKILL.md",
          size: 12,
          url: "/files/ast_1",
        },
      ],
    },
  },
} as unknown as RecordVO;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Public shares and Embed Links render chromeless. A Skill value reaches the API through the
// dashboard's context; without it the page falls back to a bare list of files.
it("opens a Skill value as a skill on a chromeless page", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("---\nname: acme-delivery\n---\n\nStep one")),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  // The server's answer to "does this address still exist?".
  const { queryKey } = createBusabaseQueryUtils(
    "/api/rpc",
    {},
    "share",
  ).nodes.resolveRouteState.queryOptions({ input: { nodeId: "clients", type: "base" } });
  client.setQueryData([...queryKey], { status: "active", nodeId: "nod_1" });
  const { hook, searchHook } = memoryLocation({ path: "/base/clients/rec_1", static: true });
  render(
    <QueryClientProvider client={client}>
      <Router hook={hook} searchHook={searchHook}>
        <BusabaseDashboard
          apiBasePath="/api/rpc"
          bases={[record.base]}
          cacheSpaceKey="share"
          changeRequests={[]}
          chromeless
          locale="en"
          nodes={[]}
          provideQueryClient={false}
          readOnlyRecordPreview
          records={[record]}
          views={[]}
          visitorKind="embed"
        />
      </Router>
    </QueryClientProvider>,
  );
  expect(await screen.findByTestId("skill-cell-panel", {}, { timeout: 5_000 })).toBeTruthy();
});
