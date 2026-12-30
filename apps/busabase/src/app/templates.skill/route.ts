import {
  agentGuideRedirect,
  agentGuideResponse,
  isBrowserPageLoad,
} from "busabase-core/agent-guide-response";
import { listTemplates } from "busabase-core/domains/templates/catalog";
import { buildTemplatePickerMarkdown } from "busabase-core/domains/templates/template-picker-skill";
import { resolveOrigin } from "~/lib/request-origin";

export const dynamic = "force-dynamic";

/** `/templates.skill`: helps an agent choose a template with its user; a browser gets the gallery. */
export async function GET(request: Request) {
  const site = resolveOrigin(request);
  if (isBrowserPageLoad(request.headers)) {
    return agentGuideRedirect(site, "/dashboard/local/templates");
  }
  const catalog = await listTemplates();
  return agentGuideResponse(
    buildTemplatePickerMarkdown({ site, catalog }),
    catalog.error ? 503 : 200,
  );
}
