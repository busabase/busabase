import { oc } from "@orpc/contract";
import { describe, expect, it } from "vitest";
import { SERVER_AUDIT_ACTIONS, SPACE_AUDIT_ACTIONS } from "./audit-actions";
import {
  checkActivityPolicy,
  declaredActions,
  exempt,
  PROCEDURE_ACTIVITY,
  reads,
  records,
} from "./audit-coverage";
import { busabaseContractRoutes } from "./busabase";

describe("PROCEDURE_ACTIVITY", () => {
  it("says for every write what it records, or why it records nothing", () => {
    // Undeclared: decide it in `audit-coverage.ts`. Recording is the default; see
    // `busabase-core/logic/audit-writer`.
    expect(checkActivityPolicy(busabaseContractRoutes, PROCEDURE_ACTIVITY)).toEqual({
      undeclared: [],
      stale: [],
    });
  });

  it("claims every action the server writes about content", () => {
    const declared = declaredActions(PROCEDURE_ACTIVITY);
    // The space's people and integrations are Cloud's; its own policy claims those.
    const own = SERVER_AUDIT_ACTIONS.filter(
      (action) => !(SPACE_AUDIT_ACTIONS as readonly string[]).includes(action),
    );
    expect(own.filter((action) => !declared.has(action))).toEqual([]);
  });
});

describe("checkActivityPolicy", () => {
  const contract = {
    things: {
      list: oc.route({ method: "GET" }),
      find: oc.route({ method: "POST" }),
      add: oc.route({ method: "POST" }),
      parts: { drop: oc.route({ method: "DELETE" }), browserOnly: oc },
    },
  };

  it("accepts a policy that answers for every write and leaves GETs alone", () => {
    expect(
      checkActivityPolicy(contract, {
        "things.find": reads,
        "things.add": records("node.purged"),
        "things.parts.drop": exempt("test"),
        "things.parts.browserOnly": exempt("test"),
      }),
    ).toEqual({ undeclared: [], stale: [] });
  });

  it("names a new write, also one without a public route", () => {
    expect(checkActivityPolicy(contract, { "things.find": reads }).undeclared).toEqual([
      "things.add",
      "things.parts.drop",
      "things.parts.browserOnly",
    ]);
  });

  it("lets one entry answer for a group, but not for its neighbours", () => {
    expect(checkActivityPolicy(contract, { "things.parts.*": exempt("test") })).toEqual({
      undeclared: ["things.find", "things.add"],
      stale: [],
    });
  });

  it("names what is left over from a procedure that is gone, or that is a GET", () => {
    expect(
      checkActivityPolicy(contract, {
        "things.*": exempt("test"),
        "things.list": reads,
        "things.gone": reads,
        "other.*": reads,
      }).stale,
    ).toEqual(["things.list", "things.gone", "other.*"]);
  });
});
