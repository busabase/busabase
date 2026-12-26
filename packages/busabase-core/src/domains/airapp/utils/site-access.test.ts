import { ORPCError } from "@orpc/client";
import { describe, expect, it } from "vitest";
// Registers every locale's split-out copy before the records are read.
import "../../../i18n/catalog";
import { siteEnvironmentMessages } from "../../../i18n/site-environment";
import {
  AirAppSiteAccessError,
  isSitePublishManageDenial,
  readSiteAccessDenial,
  siteAccessMessage,
} from "./site-access";

describe("website permission refusals", () => {
  it("classifies exact transport codes without exposing provider text", () => {
    expect(
      readSiteAccessDenial(
        new ORPCError("FORBIDDEN", {
          data: { reason: "SPACE_VAULT_MANAGE_REQUIRED" },
          message: "opaque diagnostic",
        }),
      ),
    ).toBe("space-vault-manage");
    expect(readSiteAccessDenial(new ORPCError("FORBIDDEN"))).toBe("forbidden");
    expect(readSiteAccessDenial(new ORPCError("UNAUTHORIZED"))).toBe("unauthorized");
    expect(readSiteAccessDenial(new AirAppSiteAccessError("space-vault-manage"))).toBe(
      "space-vault-manage",
    );
    expect(
      siteAccessMessage(
        { manageRequired: "Ask an admin", forbidden: "No access", unauthorized: "Sign in" },
        "space-vault-manage",
      ),
    ).toBe("Ask an admin");
  });
  it("preserves plan upgrades and transient failure recovery", () => {
    expect(
      readSiteAccessDenial(
        new ORPCError("FORBIDDEN", { data: { reason: "AIRAPP_ENGINE_PLAN_REQUIRED" } }),
      ),
    ).toBeNull();
    expect(
      readSiteAccessDenial(
        new ORPCError("FORBIDDEN", { data: { reason: "AIRAPP_SITE_PUBLISH_PLAN_REQUIRED" } }),
      ),
    ).toBeNull();
    expect(readSiteAccessDenial(new ORPCError("BAD_GATEWAY"))).toBeNull();
    expect(readSiteAccessDenial(new Error("FORBIDDEN-looking network text"))).toBeNull();
  });
  it("recognizes only a manage-level node refusal as a publish denial", () => {
    // The shape `assertNodePermission` throws for a member with write but not manage.
    expect(
      isSitePublishManageDenial(
        new ORPCError("FORBIDDEN", {
          message: "Requires manage access on this node",
          data: { nodeId: "node", required: "manage", level: "write" },
        }),
      ),
    ).toBe(true);
    // A refusal for less than manage, the Space Vault lock, a bare FORBIDDEN,
    // other codes and non-oRPC errors all keep their existing handling.
    expect(
      isSitePublishManageDenial(
        new ORPCError("FORBIDDEN", { data: { nodeId: "node", required: "write", level: "read" } }),
      ),
    ).toBe(false);
    expect(
      isSitePublishManageDenial(
        new ORPCError("FORBIDDEN", { data: { reason: "SPACE_VAULT_MANAGE_REQUIRED" } }),
      ),
    ).toBe(false);
    expect(isSitePublishManageDenial(new ORPCError("FORBIDDEN"))).toBe(false);
    expect(
      isSitePublishManageDenial(new ORPCError("UNAUTHORIZED", { data: { required: "manage" } })),
    ).toBe(false);
    expect(isSitePublishManageDenial(new Error("Requires manage access on this node"))).toBe(false);
    expect(isSitePublishManageDenial(null)).toBe(false);
  });
  it("explains both the workspace role and API key manage-access requirement", () => {
    const message = siteAccessMessage(siteEnvironmentMessages.en, "space-vault-manage");
    expect(message).toContain("workspace owner or admin");
    expect(message).toContain("Agent keys also need manage access");
    for (const copy of Object.values(siteEnvironmentMessages))
      expect(copy.manageRequired).toMatch(
        /agent|智能体密钥|智能體金鑰|エージェントキー|에이전트 키|tác nhân/i,
      );
  });
});
