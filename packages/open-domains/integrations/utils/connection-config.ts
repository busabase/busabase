import type { IntegrationProviderManifest } from "../types/provider";
import { normalizeSupabaseProjectRef } from "./supabase-project-ref";

/** Thrown for a connection setting that is missing or malformed. */
export class IntegrationConnectionConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrationConnectionConfigError";
  }
}

/** The string-valued `connectionConfig` kept with a connection, ignoring anything else. */
export function readConnectionConfig(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

/**
 * Checks the per-connection settings a manifest asks for (e.g. Supabase's
 * project) and returns the normalized values. Throws
 * `IntegrationConnectionConfigError` with a message fit to show the person.
 */
export function validateConnectionConfig(
  manifest: Pick<IntegrationProviderManifest, "providerKey" | "connectionConfig">,
  supplied: Record<string, string>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, field] of Object.entries(manifest.connectionConfig ?? {})) {
    const suppliedValue = supplied[key]?.trim();
    const value =
      manifest.providerKey === "supabase-mcp-oauth" && key === "projectRef" && suppliedValue
        ? normalizeSupabaseProjectRef(suppliedValue)
        : suppliedValue;
    if (field.required && !suppliedValue) {
      throw new IntegrationConnectionConfigError(`${field.title} is required`);
    }
    if (suppliedValue && !value) {
      throw new IntegrationConnectionConfigError(`${field.title} is invalid`);
    }
    if (value && field.pattern && !new RegExp(field.pattern).test(value)) {
      throw new IntegrationConnectionConfigError(`${field.title} is invalid`);
    }
    if (value) result[key] = value;
  }
  return result;
}

/** The MCP server URL for one connection, with its settings as query parameters. */
export function resolveMcpServerUrl(
  manifest: Pick<IntegrationProviderManifest, "providerKey" | "mcpServerUrl" | "connectionConfig">,
  connectionConfig: Record<string, string>,
): string {
  if (!manifest.mcpServerUrl) {
    throw new Error(`Provider ${manifest.providerKey} has no MCP server URL`);
  }
  const url = new URL(manifest.mcpServerUrl);
  for (const [key, field] of Object.entries(manifest.connectionConfig ?? {})) {
    const value = connectionConfig[key];
    if (value && field.queryParameter) url.searchParams.set(field.queryParameter, value);
  }
  return url.toString();
}
