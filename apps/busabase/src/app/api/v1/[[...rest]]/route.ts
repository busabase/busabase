import { ORPCError } from "@orpc/server";
import { runWithBusabaseContext, runWithLocalContext } from "busabase-core/context";
import { resolveOssFilePreviewRuntimeConfig } from "busabase-core/domains/filetree/preview-config";
import { withRequestAttribution } from "busabase-core/logic/request-attribution";
import { getBusabaseOpenApiSpec } from "busabase-core/openapi";
import { BUSABASE_API_ALLOW_HEADERS, BUSABASE_API_METHODS } from "busabase-core/openapi/cors";
import { encodeBusabaseOpenApiError } from "busabase-core/openapi/error-envelope";
import { createBusabaseOpenApiHandler } from "busabase-core/openapi/handler";
import { busabaseRouter } from "busabase-core/router";
import { busabaseDemoRouter } from "busabase-core/router-demo";
import { addCorsHeaders, createCorsHeaders } from "openlib/cors";
import { resolveDemoMode } from "openlib/ui/dashboard/demo";
import { readBuiltinVaultRuntimeEnv } from "~/domains/vault/logic/vault";
import { getBusabaseAppLL, getBusabaseLocaleFromAcceptLanguage } from "~/lib/i18n";
import { getLocalUserName } from "~/lib/local-user";
import { resolveRelayPermissionContext } from "~/lib/relay-permission";

// `nodes.purge` (the Trash page's "Delete forever") is UI-only: its route is
// commented out in the contract, so it is undocumented — but a route-less
// procedure is still SERVED at the path oRPC infers (`/api/v1/nodes/purge`).
// Dropping it here makes that path 404; the dashboard calls it over `/api/rpc`.
//
// The app-only workflow procedures are the same kind of surface: continuing a Wait
// early and bulk cancelling are for the Runs tab. Agents get the routed five.
const withoutRpcOnlySurfaces = <
  R extends {
    nodes: { purge: unknown };
    workflows: { resume: unknown; resumeElapsed: unknown; cancelQueued: unknown; waiting: unknown };
    folderFocus: unknown;
  },
>(
  router: R,
) => {
  // A person's own sidebar view (folder mode) is dashboard-only too.
  const { folderFocus: _rpcOnlyFolderFocus, ...rest } = router;
  const { purge: _rpcOnlyNodePurge, ...nodes } = router.nodes;
  const {
    resume: _rpcOnlyResume,
    resumeElapsed: _rpcOnlyResumeElapsed,
    cancelQueued: _rpcOnlyCancelQueued,
    waiting: _rpcOnlyWaiting,
    ...workflows
  } = router.workflows;
  return { ...rest, nodes, workflows };
};

// Shared with busabase-cloud on purpose: both servers mount the same contract,
// so an SDK or agent talking to either has to see the same error shape and the
// same query-string coercion. This file's own copy used to return a self-shaped
// `{ error, … }` body verbatim, which dropped `code` — see
// `busabase-core/src/openapi/error-envelope.ts` and `.../openapi/handler.ts`.
const openApiHandler = createBusabaseOpenApiHandler(withoutRpcOnlySurfaces(busabaseRouter));

const demoOpenApiHandler = createBusabaseOpenApiHandler(withoutRpcOnlySurfaces(busabaseDemoRouter));

async function handle(request: Request) {
  const url = new URL(request.url);
  const { useCase: demoUseCase, locale: demoLocale } = resolveDemoMode(
    url.searchParams,
    request.headers,
  );
  const run = () => routeRequest(request, url, Boolean(demoUseCase));

  if (demoUseCase) {
    return runWithBusabaseContext({ isDemo: true, demoUseCase, demoLocale }, run);
  }

  const vaultRuntimeEnv = await readBuiltinVaultRuntimeEnv();
  // A write can be refused before it reaches a procedure (it names a task that
  // is closed or somebody else's), outside oRPC's own error handling.
  const attributed = () =>
    withRequestAttribution(request, run).catch((error: unknown) => {
      if (!(error instanceof ORPCError)) throw error;
      return addCorsHeaders(
        Response.json(encodeBusabaseOpenApiError(error), { status: error.status }),
        BUSABASE_API_METHODS,
        BUSABASE_API_ALLOW_HEADERS,
      );
    });
  return runWithLocalContext(
    {
      vaultRuntimeEnv,
      filePreview: resolveOssFilePreviewRuntimeConfig(vaultRuntimeEnv),
      localUserName: getLocalUserName(),
      embedOrigin: url.origin,
      aclOverride: resolveRelayPermissionContext(request.headers),
      // Everything on this surface is an agent; the app talks to `/api/rpc`.
      agentSurface: true,
    },
    // Only a write carrying `x-busabase-playbook` / `x-busabase-agent` gets any
    // source provenance here; every other local request stays exactly as before
    // (no provenance). Cloud runs the same function, so both record alike.
    attributed,
  );
}

async function routeRequest(request: Request, url: URL, isDemo: boolean) {
  if (url.pathname === "/api/v1/openapi.json") {
    return addCorsHeaders(
      Response.json(await getBusabaseOpenApiSpec()),
      BUSABASE_API_METHODS,
      BUSABASE_API_ALLOW_HEADERS,
    );
  }

  if (url.pathname === "/api/v1/doc") {
    const locale = getBusabaseLocaleFromAcceptLanguage(request.headers.get("accept-language"));
    const LL = getBusabaseAppLL(locale);
    return addCorsHeaders(
      new Response(getSwaggerHtml({ lang: locale, title: LL.marketing.apiDocsTitle() }), {
        headers: {
          "content-type": "text/html; charset=utf-8",
        },
      }),
      BUSABASE_API_METHODS,
      BUSABASE_API_ALLOW_HEADERS,
    );
  }

  const result = await (isDemo ? demoOpenApiHandler : openApiHandler).handle(request, {
    context: {},
  });

  if (result.matched) {
    return addCorsHeaders(result.response, BUSABASE_API_METHODS, BUSABASE_API_ALLOW_HEADERS);
  }

  return addCorsHeaders(
    Response.json({ error: "Not found", path: url.pathname }, { status: 404 }),
    BUSABASE_API_METHODS,
    BUSABASE_API_ALLOW_HEADERS,
  );
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = () =>
  new Response(null, {
    status: 204,
    headers: createCorsHeaders(BUSABASE_API_METHODS, BUSABASE_API_ALLOW_HEADERS),
  });

const getSwaggerHtml = ({ lang, title }: { lang: string; title: string }) => `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="UTF-8" />
  <title>${title}</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
  <style>
    body { margin: 0; }
    #swagger-ui { height: 100vh; }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    window.onload = () => {
      window.ui = SwaggerUIBundle({
        url: '/api/v1/openapi.json',
        dom_id: '#swagger-ui',
        deepLinking: true,
        presets: [
          SwaggerUIBundle.presets.apis,
          SwaggerUIBundle.SwaggerUIStandalonePreset
        ],
      });
    };
  </script>
</body>
</html>`;
