import { describe, expect, it } from "vitest";
import { getMcpOauthProvider } from "../data/mcp-providers";
import {
  IntegrationConnectionConfigError,
  readConnectionConfig,
  resolveMcpServerUrl,
  validateConnectionConfig,
} from "./connection-config";

const supabase = getMcpOauthProvider("supabase-mcp-oauth");
const REF = "abcdefghijklmnopqrst";

describe("validateConnectionConfig", () => {
  it("requires Supabase's project and accepts a pasted dashboard URL", () => {
    expect(() => validateConnectionConfig(supabase, {})).toThrow(IntegrationConnectionConfigError);
    expect(
      validateConnectionConfig(supabase, {
        projectRef: `https://supabase.com/dashboard/project/${REF}/settings`,
      }),
    ).toEqual({ projectRef: REF });
  });

  it("rejects a malformed project", () => {
    expect(() => validateConnectionConfig(supabase, { projectRef: "nope" })).toThrow(
      "Project Reference is invalid",
    );
  });

  it("ignores settings a provider does not ask for", () => {
    expect(validateConnectionConfig(getMcpOauthProvider("linear-mcp"), { extra: "x" })).toEqual({});
  });
});

describe("resolveMcpServerUrl", () => {
  it("puts the project into Supabase's server URL", () => {
    const url = new URL(resolveMcpServerUrl(supabase, { projectRef: REF }));
    expect(url.searchParams.get("project_ref")).toBe(REF);
  });
});

describe("readConnectionConfig", () => {
  it("keeps only string values", () => {
    expect(readConnectionConfig({ a: "1", b: 2, c: null })).toEqual({ a: "1" });
    expect(readConnectionConfig(null)).toEqual({});
  });
});
