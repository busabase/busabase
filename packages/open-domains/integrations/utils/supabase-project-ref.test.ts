import { describe, expect, it } from "vitest";
import { normalizeSupabaseProjectRef } from "./supabase-project-ref";

const PROJECT_REF = "abcdefghijklmnopqrst";

describe("normalizeSupabaseProjectRef", () => {
  it.each([
    PROJECT_REF,
    `  ${PROJECT_REF}\n`,
    `https://supabase.com/dashboard/project/${PROJECT_REF}`,
    `https://supabase.com/dashboard/project/${PROJECT_REF}/settings/general`,
    `https://${PROJECT_REF}.supabase.co/rest/v1/`,
    `https://mcp.supabase.com/mcp?feature_groups=database&project_ref=${PROJECT_REF}`,
  ])("extracts a project ref from %s", (value) => {
    expect(normalizeSupabaseProjectRef(value)).toBe(PROJECT_REF);
  });

  it.each([
    "",
    "abcdefghijklmnopqrs",
    "abcdefghijklmnopqrs-",
    "abcdefghijklmnopqrsT",
    "https://example.com/dashboard/project/abcdefghijklmnopqrst",
    "http://supabase.com/dashboard/project/abcdefghijklmnopqrst",
    "https://supabase.com/project/abcdefghijklmnopqrst",
    "https://supabase.com/dashboard/team/abcdefghijklmnopqrst",
    "https://supabase.com/dashboard/project/team/abcdefghijklmnopqrst",
    "https://supabase.com/dashboard//project/abcdefghijklmnopqrst",
    "https://supabase.com:443/dashboard/project/abcdefghijklmnopqrst",
    "https://abcdefghijklmnopqrst.supabase.com",
    "https://extra.abcdefghijklmnopqrst.supabase.co",
    "https://mcp.supabase.com/mcp",
    "https://mcp.supabase.com/mcp/extra?project_ref=abcdefghijklmnopqrst",
    "https://mcp.supabase.com/other?project_ref=abcdefghijklmnopqrst",
    "https://mcp.supabase.com/mcp?project_ref=abcdefghijklmnopqrs-",
    "https://mcp.supabase.com/mcp?project_ref=abcdefghijklmnopqrst&project_ref=12345678901234567890",
    "https://user@supabase.com/dashboard/project/abcdefghijklmnopqrst",
    "https://user:pass@abcdefghijklmnopqrst.supabase.co",
    "https://abcdefghijklmnopqrst.supabase.co:443",
    "https://mcp.supabase.com:443/mcp?project_ref=abcdefghijklmnopqrst",
    "https://mcp.supabase.com:8443/mcp?project_ref=abcdefghijklmnopqrst",
  ])("rejects invalid or untrusted input %s", (value) => {
    expect(normalizeSupabaseProjectRef(value)).toBeNull();
  });
});
