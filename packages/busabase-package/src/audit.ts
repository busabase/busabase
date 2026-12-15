/**
 * Is this package **fit to publish**?
 *
 * Deliberately a different question from {@link validateTemplate}, and the split is
 * the point rather than an organisational preference:
 *
 * - `validateTemplate` **classifies**. Its verdict changes what install *does* — a
 *   Skill node, ownership stamps and a sample merge, versus a plain package install.
 *   Four consumers must agree on it or the catalog lies about what an install does,
 *   so it stays small and stable.
 * - `auditPackage` / `auditSkill` **advise**. Nothing behaves differently based on
 *   their verdict; they exist for the author and the reviewer, and are free to grow.
 *
 * The practical consequence: a declared screenshot that is not on disk belongs here,
 * never in `validateTemplate`. Promoting it there would stop a template installing
 * over a missing image, which is the wrong lever entirely.
 *
 * Nothing here re-checks what `validateTemplate` already decides (declared resources,
 * the sample-row ceiling, name agreement between manifest and manual, an unambiguous
 * primary AirApp). Run both; they compose.
 *
 * Purely static: no install, no network, and none of the package's own code is
 * executed — safe to run in CI over a pull request from someone you do not know.
 */

import {
  PACKAGE_SKILL_ENTRY,
  PACKAGE_SKILL_README,
  PACKAGE_SKILL_SIDECAR_DIRS,
  TEMPLATE_VIDEO_LIMIT,
  type TemplateVideo,
} from "busabase-contract/domains/package/template";
import { SkillFrontmatterSchema } from "busabase-contract/domains/skill/frontmatter";
import { i18n } from "openlib/i18n/i18n";

import { parseFrontmatter } from "./frontmatter";
import type { PackageFiles } from "./layout-read";
import type { PackageNode, PackageTree } from "./tree";

export type AuditSeverity = "error" | "warning";

export interface AuditFinding {
  severity: AuditSeverity;
  /** Stable kebab-case id, so callers can group or allowlist without matching prose. */
  rule: string;
  message: string;
}

export interface AuditOptions {
  /**
   * The directory the package was read from. The directory name IS the template's
   * identity — it must equal `busabase.json`'s `name` and the manual's `name` — so
   * without it that rule cannot run and is skipped rather than guessed.
   */
  directoryName?: string;
  /** Path prefix the files were read under, matching `readPackageTree`'s `root`. */
  root?: string;
}

/**
 * A materialized workspace id: busabase-core's `id()` is a three-letter prefix, the
 * creation time in base36, then seven random characters.
 *
 * The lookahead requiring a digit is what keeps ordinary words out — `recommendation`
 * has the right prefix and the wrong shape. A real id always carries its timestamp.
 */
const WORKSPACE_ID =
  /(?<![0-9a-z])(?:nod|bse|viw|rec|crq|ast|com|fom|shr|fvl|opr|cmt|rev|whd|aud)(?=[0-9a-z]{15}(?![0-9a-z]))(?=[0-9a-z]*\d)[0-9a-z]{15}/;

const TEXT_EXTENSIONS =
  /\.(?:js|mjs|cjs|ts|mts|cts|json|ndjson|md|html|css|ya?ml|txt)$|(?:^|\/)\.env(?:\.|$)/;

/**
 * Files that exist to *forbid* a string necessarily contain it. An AirApp's own
 * `scripts/check.mjs` asserts the obsolete API prefix is absent, and a test fixture
 * spells out the credential it proves gets rejected — scanning those turns a
 * correctly-guarded package into a failure.
 */
const IS_ASSERTION_CODE = /(?:^|\/)(?:scripts\/check\.mjs|tests?\/|[^/]*\.test\.[cm]?[jt]s)$/;

/** Lockfiles carry integrity hashes that are not ours to interpret. */
const NOT_SOURCE = /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb)$/;

/**
 * The locales Busabase renders its interface in — the same list `iStringParse`'s
 * `LocaleSchema` is built from, never a second copy. A `template.locales` key
 * outside it is legal (the schema accepts any string so an install never fails
 * over one) but no viewer is ever served it.
 */
const SUPPORTED_LOCALES: readonly string[] = i18n.locales;

/**
 * A file name that marks itself as one non-English locale's media —
 * `cover-zh-CN.webp`, `busa-rnd-ja.mp4` — following the `<name>-<locale>.<ext>`
 * convention. Case-insensitive because file systems and authors disagree on
 * `zh-cn` versus `zh-CN`; the separator may be `-`, `_` or `.`.
 */
const LOCALIZED_FILE = new RegExp(
  `[-_.](${SUPPORTED_LOCALES.filter((locale) => locale !== i18n.defaultLocale).join("|")})\\.[a-z0-9]+$`,
  "i",
);

const localeMarkedIn = (path: string): string | undefined => {
  const match = LOCALIZED_FILE.exec(path);
  if (!match) return undefined;
  return SUPPORTED_LOCALES.find((locale) => locale.toLowerCase() === match[1].toLowerCase());
};

const relativePaths = (files: PackageFiles, root = ""): string[] => {
  const prefix = root ? `${root.replace(/\/+$/, "")}/` : "";
  const out: string[] = [];
  for (const key of files.keys()) {
    if (!prefix || key.startsWith(prefix)) out.push(key.slice(prefix.length));
  }
  return out;
};

const readText = (files: PackageFiles, root: string, relative: string): string | undefined => {
  const prefix = root ? `${root.replace(/\/+$/, "")}/` : "";
  return files.get(`${prefix}${relative}`)?.toString("utf8");
};

/**
 * Audit the package layer: identity, the assets the catalog promises, and anything
 * that must never be published.
 *
 * `files` is the flat map `readPackageTree` was given, not the tree. That is load-bearing:
 * `assets/screenshots/` holds no nodes and so never reaches the tree, and "the manifest
 * promises a screenshot that does not exist" is exactly a file-level question.
 */
export const auditPackage = (
  tree: PackageTree,
  files: PackageFiles,
  options: AuditOptions = {},
): AuditFinding[] => {
  const findings: AuditFinding[] = [];
  const error = (rule: string, message: string) =>
    findings.push({ severity: "error", rule, message });
  const warn = (rule: string, message: string) =>
    findings.push({ severity: "warning", rule, message });
  const root = options.root ?? "";
  const paths = relativePaths(files, root);
  const present = new Set(paths);

  // ── One identity ───────────────────────────────────────────────────────────
  if (options.directoryName !== undefined && options.directoryName !== tree.manifest.name) {
    error(
      "package/identity",
      `Directory is "${options.directoryName}" but busabase.json declares "${tree.manifest.name}". The directory name is the package's identity, not a label beside it.`,
    );
  }

  // ── The catalog card is not a promise the repo cannot keep ─────────────────
  for (const screenshot of tree.manifest.template?.screenshots ?? []) {
    if (!present.has(screenshot)) {
      error(
        "package/screenshot-missing",
        `busabase.json declares screenshot "${screenshot}", which is not in the package. The Template Center card would render a broken image.`,
      );
    }
  }

  const video = tree.manifest.template?.video;
  if (video && !present.has(video)) {
    error(
      "package/video-missing",
      `busabase.json declares video "${video}", which is not in the package. The Template Center detail page would show a play button that leads nowhere.`,
    );
  }

  // One level's clip list — the defaults, or one locale's. The shape rules are
  // the same everywhere a list can be declared, so they live in one place.
  const auditClips = (
    where: string,
    single: string | undefined,
    clips: readonly TemplateVideo[] | undefined,
  ) => {
    if (!clips || clips.length === 0) return;
    for (const [index, clip] of clips.entries()) {
      if (!present.has(clip.src)) {
        error(
          "package/video-missing",
          `busabase.json declares video "${clip.src}" (${where}.videos[${index}]), which is not in the package. The Template Center detail page would show a play button that leads nowhere.`,
        );
      }
      if (clip.poster && !present.has(clip.poster)) {
        error(
          "package/video-poster-missing",
          `busabase.json declares poster "${clip.poster}" (${where}.videos[${index}].poster), which is not in the package.`,
        );
      }
    }
    if (clips.length > TEMPLATE_VIDEO_LIMIT) {
      error(
        "package/videos-over-limit",
        `${where}.videos declares ${clips.length} clips; the Template Center shows at most ${TEMPLATE_VIDEO_LIMIT} (the first ${TEMPLATE_VIDEO_LIMIT}), so the rest would never be seen.`,
      );
    }
    if (clips.length > 1 && clips.some((clip) => !clip.title)) {
      warn(
        "package/video-untitled",
        `${where}.videos declares ${clips.length} clips but not every one has a \`title\`. Each play button needs a distinct name, and clips without their own \`poster\` show the same picture, so the title is the only way to tell them apart.`,
      );
    }
    if (single && single !== clips[0]?.src) {
      warn(
        "package/video-shadowed",
        `${where} declares both \`video\` ("${single}") and \`videos\` (first clip "${clips[0]?.src}"). \`videos\` wins and \`video\` is ignored — drop \`video\`, or make it the first clip.`,
      );
    }
  };
  auditClips("template", video, tree.manifest.template?.videos);

  // ── Localized media: the same promise, once per locale ─────────────────────
  //
  // Missing files reuse the two rules above rather than new ids: the defect and
  // the fix are identical wherever the path was declared, and a caller grouping
  // or allowlisting by rule should not have to learn a second name for it.
  for (const [locale, media] of Object.entries(tree.manifest.template?.locales ?? {})) {
    if (!SUPPORTED_LOCALES.includes(locale)) {
      warn(
        "package/locale-unknown",
        `busabase.json declares media for locale "${locale}", which is not one Busabase shows its interface in (${SUPPORTED_LOCALES.join(", ")}). It still installs, but no viewer is ever served it — check the spelling (keys are exact, e.g. "zh-CN", not "zh").`,
      );
    } else if (locale === i18n.defaultLocale) {
      warn(
        "package/locale-default-language",
        `busabase.json declares \`template.locales.${locale}\`, but the default \`screenshots\` / \`video\` already are the English set — and they, not \`locales.${locale}\`, are what every language without its own entry falls back to. Put English media in the defaults and drop \`locales.${locale}\`, or the two drift apart.`,
      );
    }
    for (const screenshot of media.screenshots ?? []) {
      if (!present.has(screenshot)) {
        error(
          "package/screenshot-missing",
          `busabase.json declares ${locale} screenshot "${screenshot}" (template.locales.${locale}.screenshots), which is not in the package. A ${locale} viewer's Template Center card would render a broken image.`,
        );
      }
    }
    if (media.video && !present.has(media.video)) {
      error(
        "package/video-missing",
        `busabase.json declares ${locale} video "${media.video}" (template.locales.${locale}.video), which is not in the package. A ${locale} viewer's detail page would show a play button that leads nowhere.`,
      );
    }
    auditClips(`template.locales.${locale}`, media.video, media.videos);
  }

  // The default lists are what every language without its own entry sees, so a
  // file named for one locale there is shown to all the others — the mixed
  // gallery `locales` exists to replace.
  const defaults = [
    ...(tree.manifest.template?.screenshots ?? []).map((path) => ({ path, field: "screenshots" })),
    ...(video ? [{ path: video, field: "video" }] : []),
    ...(tree.manifest.template?.videos ?? []).map((clip) => ({ path: clip.src, field: "videos" })),
  ];
  for (const { path, field } of defaults) {
    const locale = localeMarkedIn(path);
    if (!locale) continue;
    warn(
      "package/localized-default-media",
      `"${path}" is in the default \`template.${field}\`, but its name marks it ${locale}. The defaults are the English set every language without its own entry falls back to; move it to \`template.locales.${locale}.${field}\`.`,
    );
  }

  // ── What must never be published ───────────────────────────────────────────
  for (const relative of paths) {
    const base = relative.slice(relative.lastIndexOf("/") + 1);
    if (/^\.env(?!\.example$)(?:\.|$)/.test(base)) {
      error(
        "package/dotenv",
        `${relative} is part of the package. Credentials belong in Vault, never in something people install.`,
      );
    }
    if (/^(?:id_rsa|id_ed25519)$/.test(base) || /\.(?:pem|p12|pfx|keystore)$/.test(base)) {
      error(
        "package/key-material",
        `${relative} looks like key material and must not be published.`,
      );
    }
    if (/(?:^|\/)(?:node_modules|dist|build)\//.test(relative)) {
      warn(
        "package/build-output",
        `${relative} looks like installed or built output. Ship source; the installer builds nothing.`,
      );
    }
  }

  // ── Somebody's live workspace, shipped to everyone ─────────────────────────
  for (const relative of paths) {
    if (!TEXT_EXTENSIONS.test(relative)) continue;
    if (NOT_SOURCE.test(relative) || IS_ASSERTION_CODE.test(relative)) continue;
    const source = readText(files, root, relative);
    if (source === undefined) continue;
    const found = WORKSPACE_ID.exec(source);
    if (found) {
      // One report per file: the fix is the same for every id in it.
      error(
        "package/workspace-ids",
        `${relative} contains "${found[0]}", a materialized workspace id. Node, Base and Space ids are whoever last ran setup's runtime state — publishing them ships one person's workspace layout to everyone.`,
      );
    }
  }

  // ── Installs, then leaves the user asking "now what?" ──────────────────────
  //
  // Warnings, never errors, and deliberately so: a package with neither is still
  // correct and still installs. What it is not is *self-driving* — the person who
  // installs it gets resources and has to supply the knowledge of how to work them,
  // which is the gap these two rules exist to name at publish time rather than in
  // a support thread.
  if (!tree.rootSkill) {
    warn(
      "template/no-skill-node",
      `This package carries no ${PACKAGE_SKILL_ENTRY}, so nothing installs a manual beside its resources. An agent working in the installed folder has nothing to read, and the person who installed it has nothing to point one at.`,
    );
  }

  if (tree.rootSkill && !tree.rootSkill.files.some((file) => file.path === PACKAGE_SKILL_README)) {
    warn(
      "template/skill-without-readme",
      `The root skill ships no ${PACKAGE_SKILL_README}, so its Skill node opens on agent prompts instead of a page that tells a person what this app does. Add one beside ${PACKAGE_SKILL_ENTRY} — see \`busabase-cli guide skill-readme\`.`,
    );
  }

  const promptless = nodesWithoutAgentPrompts(tree.nodes);
  if (promptless.length > 0) {
    warn(
      "template/node-without-prompts",
      `${promptless.length} installed node(s) carry no agentPrompts (${promptless.slice(0, 5).join(", ")}${promptless.length > 5 ? ", …" : ""}). They will show their node type's generic prompts, so nothing tells the user what THIS app is for. Write scenario prompts per node — see \`busabase-cli nodes set-agent-prompts\`.`,
    );
  }

  return findings;
};

/**
 * Node slugs (dotted by folder) with no scenario prompts of their own.
 *
 * Folders are exempt: a folder is a container, and the useful prompts hang off the
 * things inside it. Everything else is something a person opens and then has to
 * work out what to ask for.
 */
const nodesWithoutAgentPrompts = (nodes: readonly PackageNode[], prefix = ""): string[] => {
  const out: string[] = [];
  for (const node of nodes) {
    const path = `${prefix}${node.slug}`;
    if (node.type === "folder") {
      out.push(...nodesWithoutAgentPrompts(node.children, `${path}/`));
      continue;
    }
    if (!node.agentPrompts?.length) out.push(path);
  }
  return out;
};

/**
 * Audit the Skill layer: is the manual one an agent can actually act on?
 *
 * Runs for any directory carrying a root `SKILL.md` — package or not, template or not.
 * It reports nothing at all when there is no manual: a package without one is a
 * perfectly legitimate thing to publish, not a Skill that failed.
 *
 * The honest limit: a checker can tell you the frontmatter parses and the files the
 * manual points at exist. It cannot tell you the manual is *true*. Everything in
 * `SKILL.md` becomes instructions an agent acts on, and no static rule catches a
 * confident, wrong sentence about what a table means.
 */
export const auditSkill = (files: PackageFiles, options: AuditOptions = {}): AuditFinding[] => {
  const findings: AuditFinding[] = [];
  const error = (rule: string, message: string) =>
    findings.push({ severity: "error", rule, message });
  const warn = (rule: string, message: string) =>
    findings.push({ severity: "warning", rule, message });
  const root = options.root ?? "";

  // Gated on the file, not on a package tree. A Skill needs no `busabase.json` and no
  // `content/` — most Skills are not packages at all — so requiring a tree here would
  // leave the commonest kind of Skill with nothing checking it, which is the gap this
  // function exists to close.
  const source = readText(files, root, PACKAGE_SKILL_ENTRY);
  if (source === undefined) return findings;

  let body = "";
  try {
    const parsed = parseFrontmatter(source, PACKAGE_SKILL_ENTRY);
    body = parsed.body;
    const frontmatter = SkillFrontmatterSchema.safeParse(parsed.data);
    if (!frontmatter.success) {
      error(
        "skill/frontmatter",
        `${PACKAGE_SKILL_ENTRY} frontmatter is not a valid Skill declaration: ${frontmatter.error.issues
          .map((issue) => `${issue.path.join(".") || "(root)"} ${issue.message}`)
          .join("; ")}`,
      );
    } else if (frontmatter.data.description.trim() === "") {
      error(
        "skill/description",
        `${PACKAGE_SKILL_ENTRY} has no description. An agent chooses whether to reach for a Skill by reading it, so an empty one is not cosmetic — it is a Skill that never gets picked.`,
      );
    }
  } catch (cause) {
    error("skill/frontmatter", `${PACKAGE_SKILL_ENTRY}: ${(cause as Error).message}`);
    return findings;
  }

  // ── An unfinished export draft ─────────────────────────────────────────────
  const todos = (body.match(/^.*\bTODO\b.*$/gm) ?? []).length;
  if (todos > 0) {
    error(
      "skill/todo",
      `${PACKAGE_SKILL_ENTRY} still carries ${todos} TODO line(s). The export draft leaves them on purpose — an agent acts on what this file says, and a blank the author was meant to fill in is worse than nothing once it ships.`,
    );
  }

  // ── A reference that does not travel is an instruction nobody can follow ───
  const present = new Set(relativePaths(files, root));
  const sidecar = new RegExp(
    `\\]\\((\\.?/?(?:${PACKAGE_SIDECARS})/[^)\\s]+)\\)|\`((?:${PACKAGE_SIDECARS})/[^\`\\s]+)\``,
    "g",
  );
  const seen = new Set<string>();
  for (const match of body.matchAll(sidecar)) {
    const target = (match[1] ?? match[2]).replace(/^\.?\//, "");
    if (seen.has(target)) continue;
    seen.add(target);
    if (!present.has(target)) {
      warn(
        "skill/missing-reference",
        `${PACKAGE_SKILL_ENTRY} points at "${target}", which the package does not ship. An agent told to read it has an instruction it cannot satisfy.`,
      );
    }
  }

  return findings;
};

const PACKAGE_SIDECARS = PACKAGE_SKILL_SIDECAR_DIRS.join("|");
