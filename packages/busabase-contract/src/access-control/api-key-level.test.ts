import { describe, expect, it } from "vitest";
import { busabaseContractRoutes } from "../contract/busabase";
import {
  apiKeyPermissionsSchema,
  capApiKeyLevel,
  createApiKeyPermissionsSchema,
  DEFAULT_NEW_API_KEY_LEVEL,
  hasApiKeyLevel,
  PROCEDURE_PERMISSION_POLICY,
  parseBusabaseRelayPermissionLevel,
  permissionLevelForSpaceRole,
  resolveEmbedLinksCreatePermissionPolicy,
  resolveProcedurePermissionPolicy,
  resolveRequiredLevel,
  type SpaceMemberLevel,
  takesEffectAtOnce,
} from "./api-key-level";

describe("DEFAULT_NEW_API_KEY_LEVEL", () => {
  it("pre-fills new keys to write, not the wider manage or the narrower changeRequest", () => {
    expect(DEFAULT_NEW_API_KEY_LEVEL).toBe("write");
  });
});

describe("parseBusabaseRelayPermissionLevel", () => {
  it("accepts only the four permission levels", () => {
    expect(parseBusabaseRelayPermissionLevel("read")).toBe("read");
    expect(parseBusabaseRelayPermissionLevel("changeRequest")).toBe("changeRequest");
    expect(parseBusabaseRelayPermissionLevel("write")).toBe("write");
    expect(parseBusabaseRelayPermissionLevel("manage")).toBe("manage");
    expect(parseBusabaseRelayPermissionLevel("owner")).toBeNull();
    expect(parseBusabaseRelayPermissionLevel(null)).toBeNull();
  });
});

describe("hasApiKeyLevel", () => {
  it("null (legacy/unset) stored level always allows — zero behavior change for existing keys", () => {
    expect(hasApiKeyLevel(null, "read")).toBe(true);
    expect(hasApiKeyLevel(null, "changeRequest")).toBe(true);
    expect(hasApiKeyLevel(null, "write")).toBe(true);
    expect(hasApiKeyLevel(null, "manage")).toBe(true);
    expect(hasApiKeyLevel(undefined, "manage")).toBe(true);
  });

  it("ordinal comparison: a level includes everything at or below it", () => {
    expect(hasApiKeyLevel("changeRequest", "read")).toBe(true);
    expect(hasApiKeyLevel("changeRequest", "changeRequest")).toBe(true);
    expect(hasApiKeyLevel("changeRequest", "write")).toBe(false);
    expect(hasApiKeyLevel("changeRequest", "manage")).toBe(false);
    expect(hasApiKeyLevel("manage", "read")).toBe(true);
    expect(hasApiKeyLevel("manage", "manage")).toBe(true);
    expect(hasApiKeyLevel("read", "changeRequest")).toBe(false);
  });
});

describe("capApiKeyLevel", () => {
  it("a restricted key caps a higher space role — the owner-holds-a-changeRequest-key gap", () => {
    expect(capApiKeyLevel("manage", "changeRequest")).toBe("changeRequest");
    expect(capApiKeyLevel("manage", "read")).toBe("read");
    expect(capApiKeyLevel("write", "changeRequest")).toBe("changeRequest");
  });

  it("a restricted key at or above the space role is a no-op (the role is already the binding constraint)", () => {
    expect(capApiKeyLevel("changeRequest", "manage")).toBe("changeRequest");
    expect(capApiKeyLevel("read", "write")).toBe("read");
  });

  it("null/undefined stored level (legacy/unset key) applies no cap", () => {
    expect(capApiKeyLevel("manage", null)).toBe("manage");
    expect(capApiKeyLevel("changeRequest", undefined)).toBe("changeRequest");
  });
});

describe("permissionLevelForSpaceRole", () => {
  it.each([
    ["owner", "manage"],
    ["admin", "manage"],
    ["member", "write"],
    ["viewer", "read"],
    [undefined, "read"],
  ] as const)("maps %s to %s", (role, expected) => {
    expect(permissionLevelForSpaceRole(role, undefined)).toBe(expected);
  });

  it.each(["write", "changeRequest", "read"] as const)(
    "gives a member the space's own default (%s), and nobody else",
    (memberLevel) => {
      expect(permissionLevelForSpaceRole("member", memberLevel)).toBe(memberLevel);
      expect(permissionLevelForSpaceRole("owner", memberLevel)).toBe("manage");
      expect(permissionLevelForSpaceRole("admin", memberLevel)).toBe("manage");
      expect(permissionLevelForSpaceRole("viewer", memberLevel)).toBe("read");
      expect(permissionLevelForSpaceRole(undefined, memberLevel)).toBe("read");
    },
  );

  it("fails closed on a stored value it does not know, `manage` included", () => {
    for (const stored of ["everything", "manage", ""]) {
      expect(permissionLevelForSpaceRole("member", stored as SpaceMemberLevel)).toBe("read");
    }
  });
});

describe("resolveRequiredLevel", () => {
  it("a changeRequest-level key's covered procedures resolve to changeRequest", () => {
    expect(resolveRequiredLevel(["workbench", "nodes", "createChangeRequest"], "POST")).toBe(
      "changeRequest",
    );
    expect(resolveRequiredLevel(["workbench", "assets", "createUploadUrl"], "POST")).toBe(
      "changeRequest",
    );
    expect(resolveRequiredLevel(["workbench", "records", "changeRequest"], "POST")).toBe(
      "changeRequest",
    );
    expect(
      resolveRequiredLevel(["workbench", "bases", "createBulkUpdateChangeRequest"], "POST"),
    ).toBe("changeRequest");
    expect(resolveRequiredLevel(["workbench", "views", "changeRequest"], "POST")).toBe(
      "changeRequest",
    );
    expect(resolveRequiredLevel(["workbench", "fileTrees", "createChangeRequest"], "POST")).toBe(
      "changeRequest",
    );
  });

  it("denies changeRequests.merge and bases.create at higher-than-changeRequest levels", () => {
    const mergeLevel = resolveRequiredLevel(["workbench", "changeRequests", "merge"], "POST");
    const createBaseLevel = resolveRequiredLevel(["workbench", "bases", "create"], "POST");
    expect(mergeLevel).toBe("write");
    expect(createBaseLevel).toBe("write");
    // The actual gate an agent would hit: a changeRequest-level key must not
    // be able to review/merge its own proposal (the reported bug) or create
    // live data directly.
    expect(hasApiKeyLevel("changeRequest", mergeLevel)).toBe(false);
    expect(hasApiKeyLevel("changeRequest", createBaseLevel)).toBe(false);
  });

  it("classifies unified file-tree creation as write", () => {
    const level = resolveRequiredLevel(["workbench", "fileTrees", "create"], "POST");
    expect(level).toBe("write");
    expect(hasApiKeyLevel("changeRequest", level)).toBe(false);
    expect(hasApiKeyLevel("write", level)).toBe(true);
  });

  it("keeps Drive preview preparation read-only and credential updates manage-only", () => {
    expect(resolveRequiredLevel(["workbench", "fileTrees", "preparePreview"], "POST")).toBe("read");
    expect(resolveRequiredLevel(["workbench", "vault", "updatePreviewFileCredential"], "PUT")).toBe(
      "manage",
    );
  });

  it("asks for manage to change what a website shows the public, like a public share", () => {
    for (const procedure of [
      "siteGoLive",
      "siteRepublish",
      "siteRollback",
      "siteCheckAddress",
      "siteSetAddress",
      "siteBindDomain",
      "siteSetPrimaryDomain",
    ]) {
      expect(resolveRequiredLevel(["workbench", "airapps", procedure], "POST"), procedure).toBe(
        "manage",
      );
    }
    expect(resolveRequiredLevel(["workbench", "nodes", "share", "set"], "POST")).toBe("manage");
    // Preview and taking a site or domain down stay with every editor.
    for (const procedure of [
      "siteDeployPreview",
      "siteUnpublish",
      "siteAddress",
      "siteClearAddress",
      "siteUnbindDomain",
    ]) {
      expect(resolveRequiredLevel(["workbench", "airapps", procedure], "POST"), procedure).toBe(
        "write",
      );
    }
  });

  it("requires manage credentials for saving a Buda ACP API token", () => {
    const level = resolveRequiredLevel(["agents", "connections", "connectBuda"], "POST");
    expect(level).toBe("manage");
    expect(hasApiKeyLevel("write", level)).toBe(false);
    expect(hasApiKeyLevel("manage", level)).toBe(true);
  });

  it("classifies direct node metadata updates as write", () => {
    const level = resolveRequiredLevel(["workbench", "nodes", "updateMetadata"], "PATCH");
    expect(level).toBe("write");
    expect(hasApiKeyLevel("changeRequest", level)).toBe(false);
    expect(hasApiKeyLevel("write", level)).toBe(true);
  });

  it("lets a member install, because install writes nothing a member cannot write by hand", () => {
    // Every procedure the five-pass apply calls tops out at `write`, and both
    // code-carrying node types (`skill`, `airapp`) are creatable file trees —
    // so gating install above `write` only removed the one-step path, never the
    // ability to end up with the same nodes.
    for (const proc of ["fromGithub", "fromGithubStream"]) {
      const level = resolveRequiredLevel(["workbench", "install", proc], "POST");
      expect(level).toBe("write");
      expect(hasApiKeyLevel(permissionLevelForSpaceRole("member", undefined), level)).toBe(true);
      expect(hasApiKeyLevel(permissionLevelForSpaceRole("viewer", undefined), level)).toBe(false);
    }

    // Planning stays a read: a dry run creates nothing, and the plan is what
    // discloses how many skills/airapps the payload carries.
    expect(resolveRequiredLevel(["workbench", "install", "planFromGithub"], "POST")).toBe("read");
  });

  it("permits only the narrow CR preview at changeRequest while generic Node embeds stay manage", () => {
    const preview = resolveRequiredLevel(
      ["workbench", "changeRequests", "createPreviewLink"],
      "POST",
    );
    const genericEmbed = resolveRequiredLevel(["workbench", "embedLinks", "create"], "POST");
    expect(preview).toBe("changeRequest");
    expect(genericEmbed).toBe("manage");
    expect(hasApiKeyLevel("changeRequest", preview)).toBe(true);
    expect(hasApiKeyLevel("changeRequest", genericEmbed)).toBe(false);
    expect(hasApiKeyLevel("manage", genericEmbed)).toBe(true);
  });

  it("an unclassified new mutation path defaults to manage (fail-closed)", () => {
    expect(resolveRequiredLevel(["workbench", "someFutureDomain", "doSomething"], "POST")).toBe(
      "manage",
    );
    expect(resolveRequiredLevel(["workbench", "someFutureDomain", "doSomething"], "DELETE")).toBe(
      "manage",
    );
    // No `.route()` at all (e.g. an RPC-only procedure) → no method → still fails closed.
    expect(resolveRequiredLevel(["workbench", "live", "subscribe"], undefined)).toBe("manage");
  });

  it("an unclassified GET path also fails closed to manage", () => {
    expect(resolveRequiredLevel(["workbench", "someFutureDomain", "list"], "GET")).toBe("manage");
  });

  it("strips the 'workbench' mount-key prefix seen at runtime, and also accepts a bare path", () => {
    expect(resolveRequiredLevel(["workbench", "bases", "create"], "POST")).toBe("write");
    expect(resolveRequiredLevel(["bases", "create"], "POST")).toBe("write");
  });

  it("explicit manage overrides win regardless of route method", () => {
    // dump.exportTables is a POST route (not GET, despite the design doc's
    // prose) but is force-classified to manage either way.
    expect(resolveRequiredLevel(["workbench", "dump", "exportTables"], "POST")).toBe("manage");
    expect(resolveRequiredLevel(["workbench", "nodes", "purge"], "DELETE")).toBe("manage");
  });
});

describe("procedure permission policy", () => {
  it.each([
    ["exportSnapshot", "/dump/export/snapshot"],
    ["exportAssetAttachment", "/dump/export/asset-attachment"],
  ] as const)("requires explicit workspace manage for dump.%s", (procedure, routePath) => {
    const route = busabaseContractRoutes.dump[procedure]["~orpc"].route;
    expect(route).toMatchObject({ method: "POST", path: routePath });
    expect(PROCEDURE_PERMISSION_POLICY[`dump.${procedure}`]).toEqual({
      level: "manage",
      scope: "workspace",
    });

    for (const path of [
      ["dump", procedure],
      ["workbench", "dump", procedure],
    ]) {
      const policy = resolveProcedurePermissionPolicy(path);
      expect(policy).toEqual({ level: "manage", scope: "workspace" });
      for (const method of [route.method, "GET", undefined]) {
        expect(resolveRequiredLevel(path, method)).toBe("manage");
      }
      for (const level of ["read", "changeRequest", "write"] as const) {
        expect(hasApiKeyLevel(level, policy.level)).toBe(false);
      }
      expect(hasApiKeyLevel("manage", policy.level)).toBe(true);
    }
  });

  it.each(
    ["observation", "rename", "respondToInput", "snapshot", "resolveResource"].flatMap(
      (procedure) => [`agents.sessions.${procedure}`, `workbench.agents.sessions.${procedure}`],
    ),
  )("requires workspace manage for %s", (path) => {
    const segments = path.split(".");
    const policy = resolveProcedurePermissionPolicy(segments);
    const barePath = path.replace(/^workbench\./, "");
    expect(PROCEDURE_PERMISSION_POLICY[barePath]).toEqual({
      level: "manage",
      scope: "workspace",
    });
    expect(policy).toEqual({ level: "manage", scope: "workspace" });
    expect(resolveRequiredLevel(segments, undefined)).toBe("manage");
    for (const level of ["read", "changeRequest", "write"] as const) {
      expect(hasApiKeyLevel(level, policy.level)).toBe(false);
    }
    expect(hasApiKeyLevel("manage", policy.level)).toBe(true);
  });

  it.each(
    ["detail", "rename"].flatMap((procedure) => [
      `agents.connections.${procedure}`,
      `workbench.agents.connections.${procedure}`,
    ]),
  )("requires workspace manage for %s", (path) => {
    const segments = path.split(".");
    const policy = resolveProcedurePermissionPolicy(segments);
    const barePath = path.replace(/^workbench\./, "");
    expect(PROCEDURE_PERMISSION_POLICY[barePath]).toEqual({
      level: "manage",
      scope: "workspace",
    });
    expect(policy).toEqual({ level: "manage", scope: "workspace" });
    expect(resolveRequiredLevel(segments, undefined)).toBe("manage");
    for (const level of ["read", "changeRequest", "write"] as const) {
      expect(hasApiKeyLevel(level, policy.level)).toBe(false);
    }
    expect(hasApiKeyLevel("manage", policy.level)).toBe(true);
  });

  it.each(
    ["grants", "mint", "status", "complete", "cancel"].flatMap((procedure) => [
      `agents.routerEnrollment.${procedure}`,
      `workbench.agents.routerEnrollment.${procedure}`,
    ]),
  )("requires workspace manage for %s", (path) => {
    const segments = path.split(".");
    const policy = resolveProcedurePermissionPolicy(segments);
    const barePath = path.replace(/^workbench\./, "");
    expect(PROCEDURE_PERMISSION_POLICY[barePath]).toEqual({
      level: "manage",
      scope: "workspace",
    });
    expect(policy).toEqual({ level: "manage", scope: "workspace" });
    expect(resolveRequiredLevel(segments, undefined)).toBe("manage");
    for (const level of ["read", "changeRequest", "write"] as const) {
      expect(hasApiKeyLevel(level, policy.level)).toBe(false);
    }
    expect(hasApiKeyLevel("manage", policy.level)).toBe(true);
  });

  it("keeps paged record history available to node-scoped read keys", () => {
    const path = ["workbench", "activity", "listForRecordPaged"];
    expect(resolveProcedurePermissionPolicy(path)).toEqual({ level: "read", scope: "node" });
    expect(resolveRequiredLevel(path, "GET")).toBe("read");
    expect(hasApiKeyLevel("read", resolveRequiredLevel(path, "GET"))).toBe(true);
  });

  it("is exhaustive for every current Busabase contract procedure", () => {
    const paths: string[] = [];
    const visit = (value: unknown, parent: string[] = []) => {
      if (!value || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        const path = [...parent, key];
        if (child && typeof child === "object" && "~orpc" in child) {
          paths.push(path.join("."));
        } else {
          visit(child, path);
        }
      }
    };
    visit(busabaseContractRoutes);
    expect(Object.keys(PROCEDURE_PERMISSION_POLICY).sort()).toEqual(paths.sort());
  });

  it("classifies known method mismatches by semantics", () => {
    expect(resolveProcedurePermissionPolicy(["grep"])).toEqual({ level: "read", scope: "node" });
    expect(resolveRequiredLevel(["workbench", "grep"], "POST")).toBe("read");
    // Playbook search is a POST for the same reason grep is: it carries a body.
    expect(resolveProcedurePermissionPolicy(["playbooks", "search"])).toEqual({
      level: "read",
      scope: "node",
    });
    expect(resolveRequiredLevel(["workbench", "playbooks", "search"], "POST")).toBe("read");
    expect(resolveProcedurePermissionPolicy(["playbooks", "get"])).toEqual({
      level: "read",
      scope: "node",
    });
    // The dashboard's RPC-only catalog: no route, so no method — still a read.
    expect(resolveProcedurePermissionPolicy(["playbooks", "list"])).toEqual({
      level: "read",
      scope: "node",
    });
    expect(resolveRequiredLevel(["workbench", "playbooks", "list"], undefined)).toBe("read");
    expect(resolveProcedurePermissionPolicy(["forms", "submit"]).level).toBe("changeRequest");
    expect(resolveProcedurePermissionPolicy(["bases", "createField"]).level).toBe("write");
    expect(resolveProcedurePermissionPolicy(["webhooks", "list"])).toEqual({
      level: "manage",
      scope: "workspace",
    });
  });

  it("classifies the dashboard route-state guard as a node-scoped read", () => {
    expect(resolveProcedurePermissionPolicy(["nodes", "resolveRouteState"])).toEqual({
      level: "read",
      scope: "node",
    });
    expect(resolveRequiredLevel(["workbench", "nodes", "resolveRouteState"], "GET")).toBe("read");
  });

  it.each(["inboxSnapshot", "reviewCount"])(
    "classifies RPC-only %s as a node read",
    (procedure) => {
      expect(resolveProcedurePermissionPolicy(["changeRequests", procedure])).toEqual({
        level: "read",
        scope: "node",
      });
      expect(resolveRequiredLevel(["workbench", "changeRequests", procedure], undefined)).toBe(
        "read",
      );
    },
  );

  it("rejects nodeScope on creation while preserving legacy read parsing", () => {
    const legacy = { level: "read" as const, nodeScope: ["nod_private"] };
    expect(apiKeyPermissionsSchema.safeParse(legacy).success).toBe(true);
    expect(createApiKeyPermissionsSchema.safeParse(legacy).success).toBe(false);
  });

  it("keeps a space binding on read, and never accepts one on creation", () => {
    const bound = { level: "write" as const, spaceId: "spc_site" };
    expect(apiKeyPermissionsSchema.parse(bound)).toEqual(bound);
    expect(createApiKeyPermissionsSchema.safeParse(bound).success).toBe(false);
    expect(createApiKeyPermissionsSchema.unwrap().safeParse(bound).success).toBe(false);
  });
});

describe("resolveEmbedLinksCreatePermissionPolicy", () => {
  it("narrows to changeRequest ONLY for a change-request-type embed", () => {
    expect(resolveEmbedLinksCreatePermissionPolicy({ type: "change-request" })).toEqual({
      level: "changeRequest",
      scope: "workspace",
    });
  });

  it("keeps the manage baseline for whole-node links", () => {
    expect(resolveEmbedLinksCreatePermissionPolicy({ type: "node" })).toEqual({
      level: "manage",
      scope: "workspace",
    });
  });

  it("requires node-scoped write for record detail", () => {
    const policy = resolveEmbedLinksCreatePermissionPolicy({ type: "record-detail" });
    expect(policy).toEqual({ level: "write", scope: "node" });
    expect(hasApiKeyLevel("manage", policy.level)).toBe(true);
    expect(hasApiKeyLevel("write", policy.level)).toBe(true);
    expect(hasApiKeyLevel("changeRequest", policy.level)).toBe(false);
    expect(hasApiKeyLevel("read", policy.level)).toBe(false);
  });

  it("fails closed to manage for a missing, malformed, or unparsed body", () => {
    expect(resolveEmbedLinksCreatePermissionPolicy(null).level).toBe("manage");
    expect(resolveEmbedLinksCreatePermissionPolicy(undefined).level).toBe("manage");
    expect(resolveEmbedLinksCreatePermissionPolicy({}).level).toBe("manage");
    expect(resolveEmbedLinksCreatePermissionPolicy({ type: "not-a-real-type" }).level).toBe(
      "manage",
    );
  });

  it("never relaxes list/listPaged/revoke — only embedLinks.create has an input-aware policy", () => {
    // These stay on the static, input-independent table regardless of what a
    // caller might pass — there is no input-aware resolver for them at all,
    // which is itself the guarantee: a changeRequest key can never reach them.
    expect(resolveProcedurePermissionPolicy(["embedLinks", "list"])).toEqual({
      level: "manage",
      scope: "workspace",
    });
    expect(resolveProcedurePermissionPolicy(["embedLinks", "listPaged"])).toEqual({
      level: "manage",
      scope: "workspace",
    });
    expect(resolveProcedurePermissionPolicy(["embedLinks", "revoke"])).toEqual({
      level: "manage",
      scope: "workspace",
    });
  });

  it("still requires the changeRequest tier, not read or below", () => {
    const policy = resolveEmbedLinksCreatePermissionPolicy({ type: "change-request" });
    expect(hasApiKeyLevel("changeRequest", policy.level)).toBe(true);
    expect(hasApiKeyLevel("read", policy.level)).toBe(false);
  });
});

describe("takesEffectAtOnce", () => {
  it("is true for what nobody can propose, with and without the mount key", () => {
    for (const path of [
      ["webhooks", "create"],
      ["vault", "update"],
      ["dump", "importTables"],
    ]) {
      expect(takesEffectAtOnce(path, {})).toBe(true);
      expect(takesEffectAtOnce(["workbench", ...path], {})).toBe(true);
    }
  });

  it("is false for content, and for a link that only asks for a decision", () => {
    expect(takesEffectAtOnce(["docs", "create"], {})).toBe(false);
    expect(takesEffectAtOnce(["comments", "create"], {})).toBe(false);
    expect(takesEffectAtOnce(["embedLinks", "create"], { type: "change-request" })).toBe(false);
    expect(takesEffectAtOnce(["embedLinks", "create"], { type: "base" })).toBe(true);
  });
});
