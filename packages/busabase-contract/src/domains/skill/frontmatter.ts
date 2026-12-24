/**
 * `SKILL.md` frontmatter — the generic shape, independent of Busabase.
 *
 * This used to live inside `domains/package/template.ts`, which encoded an
 * assumption that no longer holds: that a Skill is a *part of* a template. Most
 * Skills are not. A Skill is a directory with a `SKILL.md` an agent reads; it
 * needs no `busabase.json`, ships no `content/`, and never installs into a
 * workspace. Busabase's own `busabase-app-creator` is one.
 *
 * Modelling it only as a template component meant there was nowhere to hang
 * checks for a plain Skill, so there were none. Hence its own file, in the
 * domain it belongs to.
 *
 * `metadata` is deliberately open: a Skill carries whatever its ecosystem
 * defines (categories, tags, risk labels, per-agent hints). The Busabase-specific
 * block that decides template-ness is layered on in `domains/package/template.ts`
 * — the template format knows about Skills, not the other way round.
 */
import { z } from "zod";

/** The entry file that makes a directory a Skill. */
export const SKILL_ENTRY_FILE = "SKILL.md";

/**
 * Directories carried alongside `SKILL.md` and installed with it.
 *
 * Not arbitrary: an agent follows what the manual says, and the manual routinely
 * points at `references/…` for detail it deliberately did not inline. A reference
 * that does not travel with the file turns into an instruction the agent cannot
 * satisfy.
 */
export const SKILL_SIDECAR_DIRS: readonly string[] = ["references", "agents", "scripts"];

export const SkillFrontmatterSchema = z.object({
  /** Identity. For a Skill inside a package this must equal the package name. */
  name: z.string().min(1),
  /**
   * How an agent decides whether to reach for this Skill at all — so an empty one
   * is not a cosmetic omission, it is a Skill that never gets picked.
   */
  description: z.string().default(""),
  /**
   * Open bag (see the module comment). One key Busabase reads from it:
   * `integrations` — see {@link parseSkillIntegrations}. It is deliberately NOT
   * declared here: a malformed value must never fail the whole frontmatter,
   * which also carries the name and description discovery ranks on.
   */
  metadata: z.object({}).passthrough().optional(),
});
export type SkillFrontmatter = z.infer<typeof SkillFrontmatterSchema>;

/** `metadata.integrations`: the tools a Skill needs connected before it can run. */
export const SKILL_INTEGRATIONS_METADATA_KEY = "integrations";

/** Most integrations one Skill may declare; anything past it is dropped, never an error. */
export const SKILL_INTEGRATIONS_MAX = 10;

/** Same shape as an integration slug (`IntegrationSlugSchema`): what `integrations connect --provider` and `--slug` take. */
const INTEGRATION_NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;

/**
 * The integrations a Skill declares in its `SKILL.md` frontmatter:
 *
 * ```yaml
 * metadata:
 *   integrations: "linear notion"
 * ```
 *
 * Agent Skills `metadata` values are strings (agentskills.io), so the value is
 * one string of provider names or integration slugs separated by spaces and/or
 * commas. A YAML list of strings is accepted too, because people write one.
 * Names are lowercased, de-duplicated, and kept in order; one that is not a
 * plausible name (`linear`, `github`, `qq-mail`, `my-server`) is skipped.
 *
 * Never throws, whatever the value: a typo in one Skill's frontmatter must not
 * break discovery for the whole space. Anything that is not a string (or a list
 * of strings) reads as "declares nothing".
 */
export const parseSkillIntegrations = (metadata: unknown): string[] => {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return [];
  const value = (metadata as Record<string, unknown>)[SKILL_INTEGRATIONS_METADATA_KEY];
  const parts =
    typeof value === "string"
      ? [value]
      : Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === "string")
        : [];
  const names: string[] = [];
  for (const part of parts) {
    for (const raw of part.split(/[\s,]+/)) {
      const name = raw.trim().toLowerCase();
      if (!INTEGRATION_NAME.test(name) || names.includes(name)) continue;
      names.push(name);
      if (names.length === SKILL_INTEGRATIONS_MAX) return names;
    }
  }
  return names;
};
