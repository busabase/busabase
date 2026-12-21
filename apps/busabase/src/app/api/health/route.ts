import { NextResponse } from "next/server";
import { addCorsHeaders, createCorsHeaders } from "openlib/cors";
import packageJson from "../../../../package.json";

const HEALTH_API_METHODS = "GET, OPTIONS";

/**
 * `version` is the coordinated Busabase version this server was built from (the
 * same number as the `busabase` npm package and the Desktop app), so
 * `busabase-cli` can tell an agent when its CLI is older than the server it talks
 * to. `edition` says which product answered — Cloud answers `"cloud"` — instead
 * of leaving clients to guess from which fields happen to be present.
 */
export const GET = () =>
  addCorsHeaders(
    NextResponse.json({
      service: "busabase",
      edition: "local",
      status: "ok",
      version: packageJson.version,
      timestamp: new Date().toISOString(),
    }),
    HEALTH_API_METHODS,
  );

export const OPTIONS = () =>
  new Response(null, {
    status: 204,
    headers: createCorsHeaders(HEALTH_API_METHODS),
  });
