import { resolveProcedurePermissionPolicy } from "busabase-contract/access-control/api-key-level";
import { describe, expect, it } from "vitest";
import { getBusabaseOpenApiSpec } from "../src/openapi/spec";

describe("Busabase OpenAPI record get route", () => {
  it("publishes one get-one operation with both selector modes", async () => {
    const spec = await getBusabaseOpenApiSpec();
    const paths = spec.paths ?? {};
    const operation = paths["/api/v1/records/get"]?.get;
    const parameters = (operation?.parameters ?? []).filter(
      (parameter): parameter is Exclude<typeof parameter, { $ref: string }> =>
        !("$ref" in parameter),
    );
    const byName = new Map(parameters.map((parameter) => [parameter.name, parameter]));

    expect(operation).toBeDefined();
    expect([...byName.keys()].sort()).toEqual(["baseId", "fieldSlug", "recordId", "valueText"]);
    expect(operation?.description).toContain("exactly one selector");
    expect(byName.get("recordId")?.schema).toEqual(
      expect.objectContaining({ description: expect.stringContaining("Use alone") }),
    );
    expect(byName.get("baseId")?.schema).toEqual(
      expect.objectContaining({ description: expect.stringContaining("Requires fieldSlug") }),
    );
    expect(operation?.responses).toHaveProperty("400");
    expect(operation?.responses).toHaveProperty("404");
  });

  it("does not publish either retired get-one path", async () => {
    const spec = await getBusabaseOpenApiSpec();
    expect(spec.paths?.["/api/v1/records/{recordId}"]).toBeUndefined();
    expect(spec.paths?.["/api/v1/records/by-field"]).toBeUndefined();
  });

  it("keeps numbered record pagination in the public contract", async () => {
    const spec = await getBusabaseOpenApiSpec();
    expect(spec.paths?.["/api/v1/records/page"]?.get).toBeDefined();
  });

  it("publishes one-CR bulk record updates", async () => {
    const spec = await getBusabaseOpenApiSpec();
    expect(
      spec.paths?.["/api/v1/bases/{baseId}/records/bulk-update-change-request"]?.post,
    ).toBeDefined();
  });

  it("publishes only the two canonical change-request action paths", async () => {
    const spec = await getBusabaseOpenApiSpec();
    expect(spec.paths?.["/api/v1/change-requests/reviews"]?.post).toBeDefined();
    expect(spec.paths?.["/api/v1/change-requests/merge"]?.post).toBeDefined();
    expect(spec.paths?.["/api/v1/change-requests/{changeRequestId}/reviews"]).toBeUndefined();
    expect(spec.paths?.["/api/v1/change-requests/{changeRequestId}/merge"]).toBeUndefined();
  });

  it("no longer publishes any of the four retired typed list/get pairs", async () => {
    const spec = await getBusabaseOpenApiSpec();
    for (const path of [
      "/api/v1/docs",
      "/api/v1/docs/{nodeId}",
      "/api/v1/files/{nodeId}",
      "/api/v1/folders",
      "/api/v1/folders/{nodeId}",
      "/api/v1/file-trees/{nodeId}",
    ]) {
      expect(spec.paths?.[path]?.get, `${path} GET must be gone`).toBeUndefined();
    }
    // `/api/v1/files` and `/api/v1/file-trees` still exist — as POST-only
    // creation routes. Only their GET twin was retired.
    expect(spec.paths?.["/api/v1/files"]?.get).toBeUndefined();
    expect(spec.paths?.["/api/v1/files"]?.post).toBeDefined();
    expect(spec.paths?.["/api/v1/file-trees"]?.get).toBeUndefined();
    expect(spec.paths?.["/api/v1/file-trees"]?.post).toBeDefined();
  });

  it("serves all four through one unified Node detail route", async () => {
    const spec = await getBusabaseOpenApiSpec();
    const operation = spec.paths?.["/api/v1/nodes/{nodeId}"]?.get;
    expect(operation).toBeDefined();
    const parameterNames = (operation?.parameters ?? [])
      .filter(
        (parameter): parameter is Exclude<typeof parameter, { $ref: string }> =>
          !("$ref" in parameter),
      )
      .map((parameter) => parameter.name)
      .sort();
    expect(parameterNames).toEqual(["nodeId", "type"]);
  });

  it("keeps the literal /nodes GET routes as their own operations", async () => {
    // They share a prefix with the new `/nodes/{nodeId}` template; if either
    // were swallowed by it, quick-jump and favorites would silently 404.
    const spec = await getBusabaseOpenApiSpec();
    expect(spec.paths?.["/api/v1/nodes/search"]?.get).toBeDefined();
    expect(spec.paths?.["/api/v1/nodes/favorites"]?.get).toBeDefined();
    expect(spec.paths?.["/api/v1/nodes/route-state/{nodeId}"]?.get).toBeDefined();
  });

  it("serves Base archive and restore through one lifecycle path", async () => {
    const spec = await getBusabaseOpenApiSpec();
    expect(spec.paths?.["/api/v1/bases/{baseId}/lifecycle/change-requests"]?.post).toBeDefined();
    expect(spec.paths?.["/api/v1/bases/{baseId}/archive/change-requests"]).toBeUndefined();
    expect(spec.paths?.["/api/v1/bases/{baseId}/restore/change-requests"]).toBeUndefined();
  });

  it("publishes the Site Vault reference pair with node write permission", async () => {
    const spec = await getBusabaseOpenApiSpec();
    const route = spec.paths?.["/api/v1/airapps/{nodeId}/site/environment"];
    expect(route?.get?.operationId).toBe("airapps.siteEnvironment");
    expect(route?.put?.operationId).toBe("airapps.siteSaveEnvironment");
    expect(JSON.stringify(route?.get?.responses)).toContain('"sourceKey"');
    expect(JSON.stringify(route?.get?.responses)).not.toContain('"value"');
    for (const procedure of ["siteEnvironment", "siteSaveEnvironment"]) {
      expect(resolveProcedurePermissionPolicy(["airapps", procedure])).toEqual({
        level: "write",
        scope: "node",
      });
    }
  });

  it("keeps the compressed public API at 193 operations", async () => {
    const spec = await getBusabaseOpenApiSpec();
    const operationCount = Object.values(spec.paths ?? {}).reduce(
      (count, pathItem) =>
        count +
        Object.keys(pathItem ?? {}).filter((key) =>
          ["get", "post", "put", "patch", "delete", "head", "options"].includes(key),
        ).length,
      0,
    );
    // Numbered pagination raised the merged develop baseline from 104 to 105;
    // consolidating four CR action operations into two brought it to 103.
    // Unified Node detail retired four typed gets and added one (-3 -> 100);
    // unified Node summary lists retired the four typed lists (-4 -> 96).
    // Collapsing Base archive + restore into one lifecycle operation (-1 -> 95).
    // Numbered change request paging for the inbox (+1 -> 96) — the cursor
    // listing stays, since "keep scrolling" and "jump to page 30 of 45" are
    // different jobs and the inbox needs both.
    // Anonymous form submit endpoint added (+1 -> 97).
    // Unified node content write: `PUT /docs/{nodeId}/body` and
    // `POST /docs/{nodeId}/change-requests` retired, replaced by ONE
    // `PUT /nodes/{nodeId}/content` that also gives whiteboard/workflow/html
    // their first reviewed write (-2 +1 -> 96). See
    // apps/busabase/content/spec/node-content-storage.md (D3).
    // Node/record-scoped Activity history pages added `GET /activity/node`
    // and `GET /activity/record` (+2 -> 98) — same public-surface treatment
    // as the existing `GET /activity/paged`.
    // The Template Center catalog added `GET /templates` (+1). It reads a
    // public repository's index and returns nothing about the workspace, so it
    // belongs on the public surface for the same reason it is a `read` in the
    // permission policy; installing from it remains `install.fromGithub`.
    // The node-avatar upload pair added `POST /nodes/icon/upload-urls` and
    // `POST /nodes/icon/confirmations` (+2) — same public-surface treatment as
    // the existing `assets.createUploadUrl`/`assets.confirm`. 98 + 1 + 2 = 101.
    // Bulk record update adds one review-first operation while preserving the
    // compressed single-record change surface (+1 -> 102).
    // The guide catalog added `GET /guides` and `GET /guides/{topic}` (+2).
    // Public for the same reason `GET /templates` is: they return static
    // documents about how Busabase works and nothing about this workspace, and
    // a `read` key that cannot read the rules it is expected to follow is the
    // situation these routes exist to end. 101 + 1 + 2 = 104.
    // Embed-link create/list/revoke now belong to this shared contract so
    // Desktop can execute them directly and Cloud can forward the same paths
    // to a remote tunnel (+3 -> 107).
    // `GET /nodes/{nodeId}/ancestors` added (+1 -> 108). Public for the same
    // reason `nodes.list` is — it returns ids from the tree the caller can
    // already read, under the same node-visibility ACL — and it is what lets a
    // depth-bounded sidebar open straight to a deep node on a cold load.
    // `GET /records/group-by` added (+1 -> 109). Public for the same reason
    // `records.count` is — it reports aggregate counts over records the caller
    // can already read — and it is what lets a board column header or a summary
    // tile show its split without draining the whole Base to the client.
    // `POST /dump/export/doc-bodies` added (+1 -> 110). The export-side
    // counterpart to the `docBodies` pseudo-table `dump.importTables` already
    // accepted: `nodes.get` refuses an ARCHIVED Doc, so a backup driven
    // through it captured 13 of 88 bodies on a real space and restored the
    // other 75 empty. Manager-gated like every other `dump.*` route.
    // `PATCH /nodes/{nodeId}/settings` added (+1 -> 111). Public for the same
    // reason `PATCH /nodes/{nodeId}/metadata` is, and gated at the same `write`
    // level: it edits one property of a node the caller can already write to.
    // What differs is the shape, not the exposure — settings takes a CLOSED
    // schema Busabase itself acts on, so an unknown key is refused rather than
    // merged, which is exactly why it is a separate endpoint instead of another
    // key in the free-form metadata bag.
    // +2 for the node agent-prompt pair (`GET`/`PUT /nodes/{id}/agent-prompts`)
    // -> 113. A read and a write rather than a field on the node: the list is
    // capped at 50 prompts x 8 KiB per locale, so it is excluded from every node
    // listing and has to be asked for on its own.
    // +2 for the mention inbox pair (`GET /comments/mentions`,
    // `POST /comments/mentions/read`) -> 115. Both are scoped to the caller
    // from context and take no user id, so on a key they read and clear that
    // key's own owner's mentions — which is precisely what makes them worth
    // publishing: being told elsewhere that someone is waiting on you is the
    // point of the feature, and a script that polls its own mentions is how
    // that happens without Busabase shipping an email pipeline. Both sit at
    // `read` in the permission policy: they expose nothing `comments.list`
    // does not, and holding the read-stamp at `write` would let a read-only
    // key see a badge it could never clear.
    // The dashboard route-state guard adds one lightweight read (+1 -> 116).
    // File Preview adds config, prepare, and OSS credential management
    // operations (+3 -> 119). All three keep the API key server-side.
    // Workspace embed-link audit adds one bounded paged read (+1 -> 120).
    // `GET /node-shares` adds the space-level public-share listing (+1 -> 121).
    // A collection of its own rather than a fourth `/nodes/{nodeId}/share`
    // route, because it is the one share question asked with NO node in hand:
    // "what in this workspace can anyone on the internet open?". Published
    // rather than kept internal for the same reason the embed-link listing is —
    // a script that audits its own workspace's exposure is exactly the kind of
    // thing an API key should be able to do. `workspace("manage")`, matching
    // `embedLinks.list`, and it returns `hasPassword` rather than any hash.
    //
    // NOTE: this branch and develop each added ONE endpoint and each bumped
    // this to 120 independently. The merge has to be 121 — a ledger like this
    // is exactly what a "clean" automerge gets silently wrong.
    // +2 -> 123: `POST /playbooks/search` + `GET /playbooks/{kind}/{nodeId}`
    // (agent-playbook-discovery.md) — node-scoped reads an agent calls first on
    // every instruction to find the skills/custom prompts the space defines.
    // Record activity pagination adds one endpoint while retaining the legacy array response.
    expect(spec.paths?.["/api/v1/activity/record/paged"]?.get).toBeDefined();
    // A reviewable ChangeRequest can now mint its own short-lived preview (+1 -> 125).
    expect(
      spec.paths?.["/api/v1/change-requests/{changeRequestId}/preview-link"]?.post,
    ).toBeDefined();
    // -1 -> 124: `DELETE /nodes/{nodeId}` (permanent purge) is UI-only now —
    // the route is commented out in the contract and only `/api/rpc` serves it.
    expect(spec.paths?.["/api/v1/nodes/{nodeId}"]?.delete).toBeUndefined();
    // +2 -> 126: one shared read/update pair for workspace-wide Agent context.
    expect(spec.paths?.["/api/v1/space-instructions"]?.get).toBeDefined();
    expect(spec.paths?.["/api/v1/space-instructions"]?.put).toBeDefined();
    // +2 -> 128: read/choose the space's welcome page (a Doc or HTML node an
    // Agent writes first and a manager then sets as Home's top card).
    expect(spec.paths?.["/api/v1/space-welcome"]?.get).toBeDefined();
    expect(spec.paths?.["/api/v1/space-welcome"]?.put).toBeDefined();
    // +1 -> 129: `GET /file-trees/{nodeId}/entries` reads one folder of a Drive,
    // so a 46k-file Drive is browsed without listing every file.
    expect(spec.paths?.["/api/v1/file-trees/{nodeId}/entries"]?.get).toBeDefined();
    // +5 -> 134: agents can see, start, cancel, and (where a step allows) decide
    // workflow runs. Continuing a Wait early and bulk cancel stay app-only.
    expect(spec.paths?.["/api/v1/workflows/{nodeId}/runs"]?.post).toBeDefined();
    expect(spec.paths?.["/api/v1/workflow-runs/{runId}/decide"]?.post).toBeDefined();
    expect(spec.paths?.["/api/v1/workflow-runs/{runId}/resume"]).toBeUndefined();
    // +1 -> 135: a failed run can be retried from the step it stopped at.
    expect(spec.paths?.["/api/v1/workflow-runs/{runId}/retry"]?.post).toBeDefined();
    // +1 -> 136: full backups resolve all physical attachments at the storage origin.
    expect(
      spec.paths?.["/api/v1/dump/export/attachments/{attachmentId}/content"]?.get,
    ).toBeDefined();
    // SQL repeatable-read SSE and readable-Asset dependency export (+2 -> 138).
    // +8 -> 146: an AirApp's website is public, not only the dashboard's: state,
    // preview (Restart), Go live, republish, unpublish, and the domain list/add/remove,
    // so an agent can publish what it changed. The local runtime stays app-only.
    expect(spec.paths?.["/api/v1/airapps/{nodeId}/site"]?.get).toBeDefined();
    expect(spec.paths?.["/api/v1/airapps/{nodeId}/site/go-live"]?.post).toBeDefined();
    expect(spec.paths?.["/api/v1/airapps/{nodeId}/site/domains/{hostname}"]?.delete).toBeDefined();
    // +1 -> 147: choose which custom domain of a website is primary (the others
    // redirect to it), or clear it, so an agent can set the address people see.
    expect(spec.paths?.["/api/v1/airapps/{nodeId}/site/domains/primary"]?.post).toBeDefined();
    // +1 -> 148: preview a record revert before submitting its change request.
    expect(spec.paths?.["/api/v1/records/{recordId}/revert-preview"]?.get).toBeDefined();
    // +2 -> 150: read/save a website's Space Vault references. Both require
    // node and workspace write access; neither transports resolved values.
    expect(spec.paths?.["/api/v1/airapps/{nodeId}/site/environment"]?.get).toBeDefined();
    expect(spec.paths?.["/api/v1/airapps/{nodeId}/site/environment"]?.put).toBeDefined();
    // +1 -> 154: `GET /files/{nodeId}/versions` lists a File node's versions.
    // Writing one adds no operation: a new version (or making an old one
    // current) is `PUT /nodes/{nodeId}/content` with `{ kind: "file" }`.
    expect(spec.paths?.["/api/v1/files/{nodeId}/versions"]?.get).toBeDefined();
    // +1 -> 155: `GET /records/batch` reads up to 100 records by id, so an app
    // resolves one screen of relation cells in one request.
    expect(spec.paths?.["/api/v1/records/batch"]?.get).toBeDefined();
    // +5: schedules — list every scheduled workflow, and create, change,
    // pause or resume the one-step kind without writing a graph.
    expect(spec.paths?.["/api/v1/schedules"]?.get).toBeDefined();
    expect(spec.paths?.["/api/v1/schedules"]?.post).toBeDefined();
    expect(spec.paths?.["/api/v1/schedules/{nodeId}"]?.patch).toBeDefined();
    expect(spec.paths?.["/api/v1/schedules/{nodeId}/pause"]?.post).toBeDefined();
    expect(spec.paths?.["/api/v1/schedules/{nodeId}/resume"]?.post).toBeDefined();
    // Two layout reads and four reviewed changes are shared by both hosts.
    const layouts = "/api/v1/bases/{baseId}/record-layouts";
    expect(spec.paths?.[layouts]?.get).toBeDefined();
    expect(spec.paths?.[`${layouts}/{layoutId}`]?.get).toBeDefined();
    expect(spec.paths?.[`${layouts}/change-requests`]?.post).toBeDefined();
    for (const action of ["update", "delete", "restore"]) {
      expect(spec.paths?.[`${layouts}/{layoutId}/${action}-change-requests`]?.post).toBeDefined();
    }
    // +4: agents — list the ones that can be asked, ask one, read its answer, stop it.
    expect(spec.paths?.["/api/v1/agents"]?.get).toBeDefined();
    expect(spec.paths?.["/api/v1/agents/ask"]?.post).toBeDefined();
    expect(spec.paths?.["/api/v1/agents/conversations/{conversationId}/answer"]?.get).toBeDefined();
    expect(spec.paths?.["/api/v1/agents/conversations/{conversationId}/stop"]?.post).toBeDefined();
    // +2 -> 172: a `skill` field's own custom agent prompts, read and replace. Not a
    // `fieldId` on the node pair: a server that predates it would drop the unknown
    // parameter and overwrite the whole Base's prompts instead of answering 404.
    const fieldPrompts = spec.paths?.["/api/v1/bases/{baseId}/fields/{fieldId}/agent-prompts"];
    expect(fieldPrompts?.get).toBeDefined();
    expect(fieldPrompts?.put).toBeDefined();
    // +5 -> 173: a comment can be edited, deleted, resolved and reopened, and a
    // caller can ask how many discussions on some content are still open.
    expect(spec.paths?.["/api/v1/comments/count"]?.get).toBeDefined();
    expect(spec.paths?.["/api/v1/comments/{commentId}"]?.patch).toBeDefined();
    expect(spec.paths?.["/api/v1/comments/{commentId}"]?.delete).toBeDefined();
    for (const action of ["resolve", "reopen"]) {
      expect(spec.paths?.[`/api/v1/comments/{commentId}/${action}`]?.post).toBeDefined();
    }
    // +1 -> 174: which discussions wait for the caller.
    expect(spec.paths?.["/api/v1/waiting"]?.get).toBeDefined();
    // +6 -> 184: tasks, what one person asks of another.
    expect(spec.paths?.["/api/v1/tasks"]?.get).toBeDefined();
    expect(spec.paths?.["/api/v1/tasks"]?.post).toBeDefined();
    expect(spec.paths?.["/api/v1/tasks/{taskId}"]?.get).toBeDefined();
    expect(spec.paths?.["/api/v1/tasks/{taskId}"]?.patch).toBeDefined();
    for (const action of ["claim", "approve"]) {
      expect(spec.paths?.[`/api/v1/tasks/{taskId}/${action}`]?.post).toBeDefined();
    }
    // +4 -> 188: what somebody writes down for themselves.
    for (const method of ["get", "post"] as const) {
      expect(spec.paths?.["/api/v1/personal-tasks"]?.[method]).toBeDefined();
    }
    for (const method of ["patch", "delete"] as const) {
      expect(spec.paths?.["/api/v1/personal-tasks/{personalTaskId}"]?.[method]).toBeDefined();
    }
    // +4 -> 192: who reviews a change, and what is proposed in some content.
    // +1 -> 193: the discussions the caller took part in, or that are still open.
    for (const place of ["nodes/{nodeId}", "change-requests/{changeRequestId}"]) {
      expect(spec.paths?.[`/api/v1/${place}/reviewer`]?.get).toBeDefined();
      expect(spec.paths?.[`/api/v1/${place}/reviewer`]?.put).toBeDefined();
    }
    // +4 -> 197: a website's short address: read it, check a name, choose it, remove it.
    const shortAddress = spec.paths?.["/api/v1/airapps/{nodeId}/site/address"];
    expect(shortAddress?.get).toBeDefined();
    expect(shortAddress?.put).toBeDefined();
    expect(shortAddress?.delete).toBeDefined();
    expect(spec.paths?.["/api/v1/airapps/{nodeId}/site/address/check"]?.get).toBeDefined();
    expect(operationCount).toBe(197);
  });
});
