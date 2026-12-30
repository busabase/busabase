import { buildSkillMarkdown } from "busabase-core/skill-doc";
import { resolveOrigin } from "~/lib/request-origin";

export const dynamic = "force-dynamic";

/**
 * Serves the local Desktop onboarding at `/SETUP_SKILL.md` (mode "local", confirmed bootstrap):
 * connect → seed a first Base → install the permanent `busabase` and
 * `busabase-app-creator` skills. The full, ongoing API surface lives in those installed skills +
 * `/api/v1/openapi.json`, not here — so this URL is purely the one-time setup doc the pasted
 * prompt points at.
 */
export async function GET(request: Request) {
  const content = buildSkillMarkdown(resolveOrigin(request), {
    mode: "local",
    stage: "bootstrap",
    editionConfirmed: true,
  });

  return new Response(content, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
    },
  });
}
