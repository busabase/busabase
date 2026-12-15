/**
 * Template extension of the `busabase-package@1` format (pure zod, client-safe).
 *
 * A **template** is a package that is ALSO an Agent Skill: the same directory
 * carries a root `SKILL.md` (what an agent reads) next to `busabase.json` +
 * `content/` (what installs into a space). Nothing under `content/` changes —
 * the whole increment lives OUTSIDE it:
 *
 *   my-app/
 *   ├── SKILL.md          ← root skill entry (+ references/ agents/ scripts/)
 *   ├── busabase.json     ← manifest, now with an optional `template` object
 *   └── content/          ← byte-identical to a plain busabase-package@1 tree
 *
 * Consequences worth stating once, because they are what make the format
 * "multiplexed" rather than a second format:
 *   - A template directory is already a VALID package. Today's `install` can
 *     install it (it just won't land the Skill node, stamp ownership, or merge
 *     the sample records).
 *   - Any package becomes a template by adding a root `SKILL.md` plus the
 *     `template` object — no migration, no v2.
 *   - `export --template` emits a `content/` byte-identical to plain `export`.
 *
 * See `apps/busabase/content/spec/template-center.md` (§5, §6.2a, §13).
 */
import { z } from "zod";

import { SkillFrontmatterSchema as BaseSkillFrontmatterSchema } from "../skill/frontmatter";

// ── Layout constants (all OUTSIDE `content/`) ────────────────────────────────

/**
 * The root skill entry file. Deliberately the same name a `skill` NODE uses as
 * its entry file, because it becomes exactly that on install: the reader lifts
 * it (plus the sidecar dirs below) into a `skill` node inside the target
 * folder, so the manual travels with the resources instead of staying on the
 * publisher's disk.
 */
export const PACKAGE_SKILL_ENTRY = "SKILL.md";

/**
 * Directories carried into the Skill node alongside `SKILL.md`.
 *
 * `scripts/` is included on purpose even though Busabase never executes it: the
 * Skill node is a file tree, a shell agent that pulls the skill back out gets a
 * working copy, and dropping the scripts would make the round-trip lossy. The
 * safety property comes from *nothing in Busabase running them*, not from
 * refusing to store them.
 */
export const PACKAGE_SKILL_SIDECAR_DIRS: readonly string[] = ["references", "agents", "scripts"];

/**
 * The root skill's overview page, carried into the Skill node beside `SKILL.md`.
 *
 * A Skill node opens on a root `README.html` as its Overview tab: the page a
 * person reads, where `SKILL.md` is what the agent follows. Only the HTML file
 * travels. A template's `README.md` is its repository page (install commands,
 * contributor notes) and stays on the publisher's side; lifting it would show
 * an installer instructions for installing the thing they just installed.
 */
export const PACKAGE_SKILL_README = "README.html";

/**
 * Per-AirApp ignore file (gitignore syntax), read at
 * `content/<airapp>/.busabaseignore`.
 *
 * An AirApp node IS the project — nodepod runs `npm run dev` against it — so the
 * package cannot simply carry "the deployable subset" as a separate copy without
 * reintroducing the two-sources-of-truth problem the template format exists to
 * remove. The ignore file lets one directory be both: the repo keeps `test/`,
 * lockfiles and coverage; the node receives only what has to run.
 *
 * `package.json` and the entry it declares can never be ignored — a validator
 * error rather than a warning, because the resulting AirApp would install fine
 * and then fail to boot, which is the failure mode hardest to attribute.
 */
export const PACKAGE_AIRAPP_IGNORE = ".busabaseignore";

/** Screenshots for the Template Center card/detail. Not nodes; never installed. */
export const PACKAGE_SCREENSHOTS_DIRNAME = "assets/screenshots";

/**
 * Sample-record ceiling per Base, enforced by the validator.
 *
 * Templates merge their sample records on install (§13.6) so the app is not
 * empty on first open and "Ask agent" has something to act on. That convenience
 * is exactly why the ceiling is low: merged records fire webhooks and
 * automations, enter commit history, and are read by agents as data. A template
 * seeds a demo, it does not ship a dataset.
 */
export const TEMPLATE_MAX_SAMPLE_RECORDS_PER_BASE = 50;

// ── Manifest extension — `busabase.json`'s `template` object ─────────────────

/**
 * Which AirApp "Run"/"open the app" means when a template carries more than one.
 *
 * Roles beyond `primary` are labels for humans and for the agent's benefit
 * ("start the admin panel"); only `primary` has mechanical meaning, and the
 * validator requires exactly one of it. Guessing is deliberately not allowed —
 * see `resolvePrimaryAirApp`.
 */
export const TEMPLATE_AIRAPP_ROLES = ["primary", "admin", "public", "tool"] as const;
export type TemplateAirAppRole = (typeof TEMPLATE_AIRAPP_ROLES)[number];

export const TemplateAirAppRefSchema = z.object({
  /** Slug of the `content/<dir>` holding the AirApp. */
  slug: z.string().min(1),
  role: z.enum(TEMPLATE_AIRAPP_ROLES),
  label: z.string().optional(),
});
export type TemplateAirAppRef = z.infer<typeof TemplateAirAppRefSchema>;

/**
 * Secrets the app expects to find in the Vault.
 *
 * DECLARED, never created: the package format has no slot for secret values and
 * must not grow one (the same "you cannot leak what the format cannot express"
 * rule the whole format is built on). Install surfaces these as a post-install
 * prompt; the user fills them in the Vault themselves.
 */
export const TemplateSecretSchema = z.object({
  key: z.string().min(1),
  description: z.string().default(""),
  required: z.boolean().default(true),
});
export type TemplateSecret = z.infer<typeof TemplateSecretSchema>;

/**
 * The most clips a template's gallery shows — App Store Connect's rule (three
 * app previews per language). Not a schema `.max()`: the catalog is fetched JSON
 * from a repository the server does not control, and one template over the
 * limit must not make every card fail to parse. `busabase-cli check` reports it
 * as an error instead, and `pickTemplateMedia` renders only the first
 * `TEMPLATE_VIDEO_LIMIT` either way.
 */
export const TEMPLATE_VIDEO_LIMIT = 3;

/**
 * One demo clip in a template's gallery.
 *
 * An object rather than a bare path, on purpose, and from the first release: the
 * catalog is read at runtime by servers that were deployed before this existed,
 * so a list of strings that later became a list of objects would break exactly
 * the servers in between. `title` is what tells two clips of one template apart
 * ("30-second tour", "Full walkthrough"); a locale that wants the title in its
 * own language declares its own `videos` list.
 *
 * `src` is package-relative in `busabase.json` and an absolute URL on the card.
 */
export const TemplateVideoSchema = z.object({
  src: z.string().min(1),
  title: z.string().optional(),
  /** Package-relative image path, resolved like a screenshot. */
  poster: z.string().min(1).optional(),
});
export type TemplateVideo = z.infer<typeof TemplateVideoSchema>;

/**
 * One locale's own gallery media — the value side of `template.locales`.
 *
 * All fields optional and independent: a locale that only re-recorded the clip
 * declares just `video` (or `videos`) and keeps the default screenshots. Paths
 * are package-relative in `busabase.json` and absolute URLs on the catalog card;
 * the shape is the same, which is why the card VO reuses this schema.
 */
export const TemplateLocaleMediaSchema = z.object({
  /** Replaces the default list WHOLE for this locale — never merged per index. */
  screenshots: z.array(z.string()).optional(),
  video: z.string().optional(),
  /** Replaces the default clips WHOLE for this locale; wins over `video` here. */
  videos: z.array(TemplateVideoSchema).optional(),
});
export type TemplateLocaleMedia = z.infer<typeof TemplateLocaleMediaSchema>;

/**
 * Per-locale media keyed by locale (`"zh-CN"`, `"ja"`).
 *
 * Keys are plain strings on purpose, not the supported-locale enum: a template
 * written for a locale this server does not know yet must still install. The
 * audit warns about such keys; the schema never rejects them.
 */
export const TemplateLocalesSchema = z.record(z.string(), TemplateLocaleMediaSchema);
export type TemplateLocales = z.infer<typeof TemplateLocalesSchema>;

export const TemplateManifestSchema = z.object({
  /** Template Center category, e.g. `"crm"`, `"email"`, `"content"`. */
  category: z.string().min(1),
  tags: z.array(z.string()).default([]),
  /** Card/detail screenshots, package-relative (`assets/screenshots/overview.webp`). */
  screenshots: z.array(z.string()).default([]),
  /**
   * Optional demo clip, package-relative (`assets/recordings/busa-crm.mp4`).
   *
   * No companion poster field on purpose: the detail page uses
   * `screenshots[0]`, which the catalog already requires to be the cover. One
   * declared path instead of two that can disagree with each other.
   *
   * Note for anyone adding a sibling field here: this is a plain `z.object`, so
   * an unrecognized key in `busabase.json` is silently stripped rather than
   * rejected. A template cannot declare a field ahead of the schema landing —
   * it just vanishes, with no error from `busabase-cli check`.
   */
  video: z.string().optional(),
  /**
   * Several demo clips, in the order they are shown (cover first, then these,
   * then the screenshots), at most `TEMPLATE_VIDEO_LIMIT`.
   *
   * `video` stays the one-clip shorthand and is unchanged. When `videos` is
   * declared it wins, and the catalog index still writes `video` as the first
   * entry's path so servers deployed before this field existed keep showing one
   * clip instead of none.
   */
  videos: z.array(TemplateVideoSchema).optional(),
  /**
   * Localized gallery media, the App Store / Google Play rule: a viewer whose
   * locale has an entry sees that entry's `screenshots` / `video` / `videos`; anything the
   * entry leaves out, and every locale without an entry, falls back to the two
   * fields above. Those stay the English/default set — they are what every
   * deployed server and CLI already reads, so their meaning cannot change.
   *
   * `{ "zh-CN": { "screenshots": ["assets/screenshots/cover-zh-CN.webp"],
   *               "video": "assets/recordings/busa-rnd-zh-CN.mp4" } }`
   *
   * Additive by construction: an older parser strips the key (see the note on
   * `video`), so an older server simply shows the defaults. Selection lives in
   * one place — `pickTemplateMedia` in `domains/templates/media`.
   */
  locales: TemplateLocalesSchema.optional(),
  /**
   * Ready-made prompts shown after install ("Ask agent" prefills the first).
   *
   * They are the difference between a folder of tables and something a user can
   * *use*: the point of a template is that the agent already knows the job, and
   * these are how that is made visible rather than left for the user to guess.
   */
  agentPrompts: z.array(z.string()).default([]),
  /** Single-AirApp shorthand. Mutually exclusive with `airapps`. */
  airapp: z.string().optional(),
  /** Multi-AirApp form. Exactly one entry must have `role: "primary"`. */
  airapps: z.array(TemplateAirAppRefSchema).optional(),
  /**
   * Bumped by the author when the declared resource shape changes.
   *
   * Part of the ownership stamp, so BOTH doors must agree on it: the installer
   * writes it, and a skill's own `setup.mjs` compares against it to decide
   * whether a node it finds is its own current shape or an older one to repair.
   * Defaulted rather than required so an author who never versions their app
   * still gets a stamp both sides recognise.
   */
  schemaVersion: z.number().int().nonnegative().default(1),
  vaultNamespace: z.string().optional(),
  secrets: z.array(TemplateSecretSchema).default([]),
  requires: z
    .object({
      airapp: z.boolean().optional(),
    })
    .default({}),
});
export type TemplateManifest = z.infer<typeof TemplateManifestSchema>;

/**
 * The Template Center's one axis Airtable/Notion galleries have no equivalent
 * of: not what a template is *for*, but whether installing it lets an agent
 * act on your behalf. `gated-write` drafts and waits for a human; `local-write`
 * only ever touches this space's own tables; `read-only` never writes;
 * `sandbox` seeds generated demo data rather than a real workflow.
 */
export const TEMPLATE_RISK_LEVELS = ["gated-write", "local-write", "read-only", "sandbox"] as const;
export const TemplateRiskLevelSchema = z.enum(TEMPLATE_RISK_LEVELS);
export type TemplateRiskLevel = (typeof TEMPLATE_RISK_LEVELS)[number];

/**
 * Normalize a declared `risk` string to a known level, or `undefined`.
 *
 * Deliberately never throws. The frontmatter field stays a free-form string
 * (see `SkillBusabaseMetadataSchema` below) so an author's typo or an
 * already-published package using a since-retired term (`"review-first"`, from
 * before this enum existed) fails soft — the card shows "undeclared" instead of
 * guessing, and the package still installs. Only `busabase-cli check` should
 * ever turn an unrecognized value into something the author sees and fixes.
 */
export const parseTemplateRisk = (raw: string | undefined): TemplateRiskLevel | undefined => {
  const result = TemplateRiskLevelSchema.safeParse(raw);
  return result.success ? result.data : undefined;
};

/**
 * `metadata.busabase` inside the root `SKILL.md`'s YAML frontmatter.
 *
 * `template: true` is an EXPLICIT opt-in, not an inference from "this skill
 * happens to contain a package". Publishing a template means accepting that
 * installers will run its AirApp code and feed its SKILL.md to their agent; that
 * deserves a deliberate flag rather than a side effect of directory shape.
 */
export const SkillBusabaseMetadataSchema = z.object({
  template: z.boolean().default(false),
  folderSlug: z.string().optional(),
  /** Resource keys the manual talks about; each must exist under `content/`. */
  resources: z.array(z.string()).default([]),
  /**
   * Free-form on purpose — see `parseTemplateRisk`. Validating this to the enum
   * here would turn a stranger's typo or a retired term into a hard parse
   * failure for the whole frontmatter, which is a worse outcome than a card
   * that cannot show a risk badge.
   */
  risk: z.string().optional(),
});
export type SkillBusabaseMetadata = z.infer<typeof SkillBusabaseMetadataSchema>;

/**
 * Root `SKILL.md` frontmatter, as the template format sees it.
 *
 * The generic Skill shape lives in `domains/skill/frontmatter` — a Skill is not a
 * template component, and most Skills are not templates at all. This narrows the
 * open `metadata` bag to the one block that decides template-ness, so the
 * dependency runs the only direction that is true: the template format knows
 * about Skills, not the other way round.
 */
export const SkillFrontmatterSchema = BaseSkillFrontmatterSchema.extend({
  metadata: z
    .object({
      busabase: SkillBusabaseMetadataSchema.optional(),
    })
    .passthrough()
    .optional(),
});
export type SkillFrontmatter = z.infer<typeof SkillFrontmatterSchema>;

/**
 * Resolve which AirApp is the app, or explain why it cannot be resolved.
 *
 * Order matters and mirrors §5.4: an explicit declaration always wins, a single
 * candidate is unambiguous enough to accept, and anything else is an error the
 * publisher must resolve. Ambiguity is never resolved by picking the first
 * alphabetically — a template that silently opens the wrong app is worse than
 * one that refuses to publish.
 */
export const resolvePrimaryAirApp = (
  template: TemplateManifest | undefined,
  airAppSlugsInContent: readonly string[],
): { slug: string } | { error: string } => {
  if (template?.airapp && template.airapps?.length) {
    return { error: "`template.airapp` and `template.airapps` are mutually exclusive." };
  }
  if (template?.airapp) {
    return airAppSlugsInContent.includes(template.airapp)
      ? { slug: template.airapp }
      : { error: `template.airapp "${template.airapp}" has no matching AirApp under content/.` };
  }
  if (template?.airapps?.length) {
    const primaries = template.airapps.filter((entry) => entry.role === "primary");
    if (primaries.length !== 1) {
      return {
        error: `template.airapps must declare exactly one entry with role "primary" (found ${primaries.length}).`,
      };
    }
    const [primary] = primaries;
    const unknown = template.airapps.filter((entry) => !airAppSlugsInContent.includes(entry.slug));
    if (unknown.length) {
      return {
        error: `template.airapps references AirApps missing from content/: ${unknown.map((entry) => entry.slug).join(", ")}.`,
      };
    }
    return { slug: primary.slug };
  }
  if (airAppSlugsInContent.length === 1) return { slug: airAppSlugsInContent[0] };
  if (airAppSlugsInContent.length === 0) return { error: "This package contains no AirApp." };
  return {
    error: `content/ has ${airAppSlugsInContent.length} AirApps; declare which one is primary via template.airapp or template.airapps.`,
  };
};

// ── Ownership stamps — how both doors recognise "I already installed this" ───

/**
 * The single definition of the ownership stamp, imported by BOTH writers.
 *
 * Two independent code paths create the same resources: `busabase-package`'s
 * apply (UI / CLI install) and `busabase-sdk`'s `provisionDeclaredResources`
 * (a skill's own `setup.mjs`). They recognise each other's work only by the
 * shape of this stamp — the SDK treats an unstamped-or-differently-stamped node
 * as someone else's and raises `SETUP_CONFLICT`. If the two ever drift, a user
 * who installed from the Template Center and then ran the skill in their shell
 * gets a hard conflict on their own data, which is why this lives in the
 * contract package and neither side is allowed to re-declare it locally.
 */
export const APP_OWNERSHIP_METADATA_KEYS = {
  appId: "appId",
  resourceKey: "resourceKey",
  schemaVersion: "schemaVersion",
} as const;

/** Stamp on every resource node (Base, Drive, AirApp, …) an app owns. */
export const AppResourceOwnershipSchema = z.object({
  appId: z.string().min(1),
  /** Stable internal handle (`"contacts"`), NOT the installed slug. */
  resourceKey: z.string().min(1),
  schemaVersion: z.number().int().nonnegative(),
});
export type AppResourceOwnership = z.infer<typeof AppResourceOwnershipSchema>;

/**
 * The `resourceKey` reserved for an app's root Folder.
 *
 * `busabase-sdk` recognises an app's own Folder by looking for exactly this
 * value (`ownsAppRoot`), so the installer must write it too — a Folder stamped
 * with anything else reads as a stranger's, and the skill's own `setup.mjs`
 * then refuses to touch its own workspace with `SETUP_CONFLICT`. Exported so
 * neither side carries the string literal privately.
 */
export const APP_ROOT_RESOURCE_KEY = "app-root";

/**
 * Stamp on the app's root Folder.
 *
 * Structurally a resource stamp — `appId` + `resourceKey` + `schemaVersion`,
 * because that triple is what the SDK checks — plus install-only extras.
 * `source` is what makes an upgrade offer possible at all (which repo/ref this
 * came from), and `version` is what it is compared against. Node metadata is
 * shallow-merged, so the extras sit alongside the triple rather than replacing
 * it; a `setup.mjs` that never sets them is unaffected.
 */
export const AppRootOwnershipSchema = AppResourceOwnershipSchema.extend({
  resourceKey: z.literal(APP_ROOT_RESOURCE_KEY),
  version: z.string().optional(),
  source: z
    .object({
      repo: z.string().optional(),
      ref: z.string().optional(),
      subdir: z.string().optional(),
    })
    .optional(),
  installedAt: z.string().optional(),
});
export type AppRootOwnership = z.infer<typeof AppRootOwnershipSchema>;

/**
 * Marks the Skill node lifted from the package root.
 *
 * Needed in both directions: export lifts exactly this node back out to the
 * package root instead of writing it under `content/` (which would create the
 * duplicate the format exists to avoid), and the agent wiring lists exactly
 * these nodes as "app manuals available in this space".
 */
export const TEMPLATE_SKILL_METADATA_KEY = "isTemplateSkill";

export const TemplateSkillOwnershipSchema = z.object({
  appId: z.string().min(1),
  [TEMPLATE_SKILL_METADATA_KEY]: z.literal(true),
});
export type TemplateSkillOwnership = z.infer<typeof TemplateSkillOwnershipSchema>;
