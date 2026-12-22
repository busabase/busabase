/**
 * Install planning: package tree + the target space's current state → a plan, a
 * collision report, and the `--dry-run` rendering. Creates nothing.
 *
 * Active node slugs are unique by `(spaceId, nodeType, slug)`. Every package
 * node therefore collides against same-type nodes anywhere in the target space,
 * while different types may intentionally reuse the same slug. Renaming a base
 * must also rewrite every relation `targetBaseSlug` that points at it.
 */
import { PACKAGE_MAX_FILE_COUNT } from "busabase-contract/domains/package/types";
import { NodeSlugSchema } from "busabase-contract/node-slug";
import { iStringParse } from "openlib/i18n/i-string";
import type { PackageClient } from "./client";
import { buildRecordCreateLayers } from "./record-dependencies";
import { validateTemplate } from "./template";
import {
  collectBaseNodes,
  type PackageBaseNode,
  type PackageNode,
  type PackageTree,
  suggestSlug,
  walkNodes,
} from "./tree";

/** The subset of `nodes.list`'s output the planner needs. */
export interface ExistingNode {
  id: string;
  slug: string;
  type: string;
  children?: ExistingNode[];
}

export interface TargetState {
  /** The target folder, when it already exists anywhere in the space. */
  targetFolder: ExistingNode | undefined;
  /** Every active node slug in the space, grouped by node type. */
  existingNodeSlugsByType: ReadonlyMap<string, ReadonlySet<string>>;
}

const flattenExistingNodes = (nodes: readonly ExistingNode[]): ExistingNode[] => {
  const result: ExistingNode[] = [];
  const visit = (node: ExistingNode): void => {
    result.push(node);
    for (const child of node.children ?? []) visit(child);
  };
  for (const node of nodes) visit(node);
  return result;
};

/**
 * The target folder is addressed by slug. Folder slugs are space-unique, so its
 * tree depth is irrelevant and the match is unambiguous.
 */
export const findTargetFolder = (
  nodes: readonly ExistingNode[],
  slug: string,
): ExistingNode | undefined => {
  return flattenExistingNodes(nodes).find((node) => node.slug === slug && node.type === "folder");
};

/**
 * Read the target space's current node identity state before planning. Kept
 * next to {@link buildInstallPlan} so the CLI and the
 * server-side install domain resolve collisions from identical inputs.
 */
export const resolveTargetState = async (
  client: PackageClient,
  targetFolderSlug: string,
): Promise<TargetState> => {
  const listedNodes = (await client.nodes.list({})) as unknown as ExistingNode[];
  const slugsByType = new Map<string, Set<string>>();
  for (const node of flattenExistingNodes(listedNodes)) {
    const slugs = slugsByType.get(node.type) ?? new Set<string>();
    slugs.add(node.slug);
    slugsByType.set(node.type, slugs);
  }
  return {
    targetFolder: findTargetFolder(listedNodes, targetFolderSlug),
    existingNodeSlugsByType: slugsByType,
  };
};

export type CollisionKind = "node" | "base";

export interface PlanCollision {
  kind: CollisionKind;
  nodeType: string;
  slug: string;
  /** Human-readable location, e.g. `my-package/product-catalog`. */
  path: string;
  /** Set when `--rename` resolved it. */
  renamedTo?: string;
}

export interface PlanCounts {
  folders: number;
  docs: number;
  bases: number;
  records: number;
  skills: number;
  airapps: number;
  drives: number;
  files: number;
}

export interface InstallPlan {
  targetFolderSlug: string;
  /** Independent target chosen for this install; it must never reuse a folder. */
  newFolder?: { slug: string; name: string };
  /** Existing target folder to reuse, including the workspace root itself. */
  existingTargetFolderNodeId?: string;
  /** The tree to apply — already rewritten when `--rename` resolved collisions. */
  tree: PackageTree;
  collisions: PlanCollision[];
  warnings: string[];
  counts: PlanCounts;
  /** True only when a record carries a relation value — see {@link hasUnlinkableRelationValues}. */
  requiresAutoMerge: boolean;
  /**
   * Installed node slug → the slug the package declared, for every node whose
   * slug this plan rewrote (folder-prefixing, `--rename`, or both).
   *
   * The ownership stamp has to carry the ORIGINAL: an app looks its own Base up
   * by a stable internal handle (`contacts`), and if the stamp recorded the
   * installed slug instead, the same app installed into two folders would
   * appear to be two different apps to its own code.
   */
  resourceKeysBySlug: Record<string, string>;
  /**
   * Whether this package installs AS an app (Skill node, ownership stamps,
   * sample-record merge).
   *
   * Decided HERE, against the package as the author wrote it, and carried
   * forward — not re-derived later. The plan rewrites slugs (folder-prefixing,
   * `--rename`), and the validator cross-checks the manual's declared resources
   * against those slugs; asking it again after the rewrite makes a perfectly
   * valid template fail its own resource check and silently install as a plain
   * package, stamping nothing. One evaluation, one answer.
   */
  isTemplate: boolean;
}

export interface BuildPlanOptions {
  /** Defaults to the manifest name (§12). */
  intoFolder?: string;
  /** The host resolves an automatic slug once, then reuses it for this install. */
  newFolder?: { slug: string; name?: string };
  rename?: boolean;
  /**
   * Prefix each Base's slug with the target folder's, so `reviews` installs as
   * `kelly-email-reviews`.
   *
   * Base slugs are unique per SPACE, not per folder, and templates converge on
   * the same generic names — `settings`, `contacts`, `tasks`. Without a prefix
   * the second template a user installs collides on names the author never
   * chose to share, and the best outcome available is a `-2` suffix nobody can
   * predict. Prefixing makes the collision not happen in the first place.
   *
   * Defaults to on for templates (which is where the convergence problem is)
   * and off otherwise, so existing packages keep the slugs their authors wrote.
   * Nothing depends on the resulting slug: the ownership stamp records each
   * node's ORIGINAL package slug as its `resourceKey`, which is the handle an
   * app's own code looks it up by.
   */
  prefixBaseSlugs?: boolean;
  /**
   * Whether a template's sample records will be merged on install (apply's
   * default is yes).
   *
   * Only affects `requiresAutoMerge`, and only for templates — but it matters:
   * that flag makes the dashboard demand "install without review", which merges
   * the AirApp CODE too. A template whose records merge anyway has no reason to
   * demand it, and demanding it would push the user into auto-merging exactly
   * the part that must stay review-first.
   */
  installSampleRecords?: boolean;
}

export const buildInstallPlan = (
  tree: PackageTree,
  target: TargetState,
  options: BuildPlanOptions = {},
): InstallPlan => {
  if (options.newFolder && options.intoFolder !== undefined) {
    throw new Error("Choose either a new folder or an existing target slug, not both.");
  }
  const targetFolderSlug =
    options.newFolder?.slug ?? options.intoFolder ?? suggestSlug(tree.manifest.name);
  assertInstallTargetSlug(targetFolderSlug);
  const newFolder = options.newFolder
    ? {
        slug: targetFolderSlug,
        name: options.newFolder.name?.trim() ?? installFolderName(tree),
      }
    : undefined;
  if (newFolder && !newFolder.name) throw new Error("The folder name must not be empty.");
  if (
    newFolder &&
    (target.targetFolder || target.existingNodeSlugsByType.get("folder")?.has(targetFolderSlug))
  ) {
    throw new Error("The new installation folder already exists. Preview the install again.");
  }
  const warnings: string[] = [];

  assertPackageNodeIdentitiesUnique(tree);

  // Prefixing happens BEFORE collision detection, because the prefixed slug is
  // the one that will actually be created — detecting collisions on the
  // package's own slugs would report clashes that prefixing already avoided and
  // miss any the prefix introduces.
  const isTemplate = validateTemplate(tree).ok;
  const shouldPrefix = options.prefixBaseSlugs ?? isTemplate;
  const prefixed = shouldPrefix ? prefixBaseSlugs(tree, targetFolderSlug) : tree;
  const resourceKeysBySlug: Record<string, string> = {};
  for (const [installedSlug, originalSlug] of collectSlugRewrites(tree, prefixed)) {
    resourceKeysBySlug[installedSlug] = originalSlug;
  }

  const collisions = findCollisions(prefixed, targetFolderSlug, target);

  let planned = prefixed;
  if ((options.rename ?? Boolean(newFolder)) && collisions.length > 0) {
    planned = applyRenames(prefixed, collisions, target.existingNodeSlugsByType);
    // A rename layers on top of a prefix, so re-derive against the ORIGINAL
    // tree — otherwise a doubly-rewritten node would record its prefixed slug
    // as the app's handle instead of the one the package declared.
    for (const [installedSlug, originalSlug] of collectSlugRewrites(tree, planned)) {
      resourceKeysBySlug[installedSlug] = originalSlug;
    }
  }

  // Validate required sample-relation dependencies before the install creates
  // a Folder, Base, or executable-content ChangeRequest. applyInstall repeats
  // this pure check for callers that construct an InstallPlan themselves.
  buildRecordCreateLayers(planned.nodes);

  collectWarnings(planned, warnings);
  const counts = countTree(planned, isTemplate);
  if (counts.files > PACKAGE_MAX_FILE_COUNT) {
    throw new Error(
      `Package has ${counts.files} files, above the ${PACKAGE_MAX_FILE_COUNT}-file limit. Nothing was installed.`,
    );
  }

  return {
    targetFolderSlug,
    ...(newFolder ? { newFolder } : {}),
    existingTargetFolderNodeId: target.targetFolder?.id,
    tree: planned,
    collisions,
    warnings,
    counts,
    requiresAutoMerge:
      collectBaseNodes(planned.nodes).some(hasUnlinkableRelationValues) &&
      // A template merges its own sample records (apply's `installSampleRecords`),
      // so pass 5 does have record ids to link and the user need not be pushed
      // into a full auto-merge install.
      !(isTemplate && (options.installSampleRecords ?? true)),
    resourceKeysBySlug,
    isTemplate,
  };
};

/** The name a newly created install folder gets: `content/_folder.json`'s, else the manifest's. */
export const installFolderName = (tree: PackageTree): string =>
  tree.rootFolder?.name ?? tree.manifest.name;

/** Defense for CLI/internal plans as well as the server's validated DTOs. */
export const assertInstallTargetSlug = (slug: string): void => {
  if (!NodeSlugSchema.safeParse(slug).success) {
    throw new Error(
      "The target folder slug must contain only lowercase letters, digits, and hyphens.",
    );
  }
};

/**
 * Rewrite every Base slug to `<folder>-<slug>`, following relation targets.
 *
 * A Base already carrying the prefix is left alone, so re-planning an installed
 * package (an upgrade, a retry) does not stack `kelly-email-kelly-email-…`.
 * Only Bases are prefixed: every other node type is scoped to its parent
 * folder, so only Bases can collide across folders in the first place.
 */
const prefixBaseSlugs = (tree: PackageTree, folderSlug: string): PackageTree => {
  const renames = new Map<string, string>();
  for (const node of walkNodes(tree.nodes)) {
    if (node.type !== "base") continue;
    if (node.slug === folderSlug || node.slug.startsWith(`${folderSlug}-`)) continue;
    renames.set(node.slug, `${folderSlug}-${node.slug}`);
  }
  if (renames.size === 0) return tree;

  const rewriteField = <T extends { options: { targetBaseSlug?: string } }>(field: T): T => {
    const target = field.options.targetBaseSlug;
    if (!target) return field;
    const renamed = renames.get(target);
    return renamed ? { ...field, options: { ...field.options, targetBaseSlug: renamed } } : field;
  };

  const rewrite = (node: PackageNode): PackageNode => {
    if (node.type === "folder") return { ...node, children: node.children.map(rewrite) };
    if (node.type !== "base") return node;
    return {
      ...node,
      slug: renames.get(node.slug) ?? node.slug,
      base: { ...node.base, fields: node.base.fields.map(rewriteField) },
    };
  };

  return { ...tree, nodes: tree.nodes.map(rewrite) };
};

/**
 * Pair up two trees that differ only in slugs, walking them in lockstep.
 *
 * Position-based rather than slug-based on purpose: after a rewrite the slugs
 * are exactly what no longer match, so they cannot be the join key. Both trees
 * come from the same source and every rewrite preserves order, so position is
 * stable.
 */
const collectSlugRewrites = (
  original: PackageTree,
  rewritten: PackageTree,
): Array<[installedSlug: string, originalSlug: string]> => {
  const pairs: Array<[string, string]> = [];
  const walk = (before: readonly PackageNode[], after: readonly PackageNode[]): void => {
    for (const [index, beforeNode] of before.entries()) {
      const afterNode = after[index];
      if (!afterNode) continue;
      pairs.push([afterNode.slug, beforeNode.slug]);
      if (beforeNode.type === "folder" && afterNode.type === "folder") {
        walk(beforeNode.children, afterNode.children);
      }
    }
  };
  walk(original.nodes, rewritten.nodes);
  return pairs;
};

/**
 * The ONLY thing that genuinely can't survive a review-first install: a record that
 * carries a relation VALUE. A relation value is the id of another record, and those
 * ids exist only once the record change requests are merged (pass 5) — so
 * review-first would install the relation empty.
 *
 * Deliberately narrower than `PACKAGE_DEFERRED_FIELD_TYPES`. Being deferred to pass 2
 * is about *ordering* (a relation's `targetBaseSlug` needs its target base to exist;
 * an AI field's `ai.sourceFieldIds` need sibling field ids), and passes 2-3 now always
 * run against an immediately-created Base — so an AI field needs no merged records and
 * must not force `--auto-merge` on the user. Nor must a relation *schema* with no
 * relation values to link.
 */
export const hasUnlinkableRelationValues = (node: PackageBaseNode): boolean => {
  const relationSlugs = node.base.fields
    .filter((field) => field.type === "relation")
    .map((field) => field.slug);
  if (relationSlugs.length === 0) return false;
  return node.records.some((record) =>
    relationSlugs.some((slug) => {
      const value = record.fields[slug];
      return Array.isArray(value) ? value.length > 0 : Boolean(value);
    }),
  );
};

const findCollisions = (
  tree: PackageTree,
  targetFolderSlug: string,
  target: TargetState,
): PlanCollision[] => {
  const collisions: PlanCollision[] = [];
  const check = (type: string, slug: string): void => {
    if (!target.existingNodeSlugsByType.get(type)?.has(slug)) return;
    collisions.push({
      kind: type === "base" ? "base" : "node",
      nodeType: type,
      slug,
      path: `${targetFolderSlug}/…/${slug} (${type} slugs are unique per space)`,
    });
  };
  for (const node of walkNodes(tree.nodes)) check(node.type, node.slug);
  // A template's manual is NOT in `tree.nodes` — it is lifted out to
  // `tree.rootSkill` by `layout-read`, and `applyInstall` creates it separately
  // in pass 1. It was therefore invisible to collision detection, to `--rename`
  // and to the plan's own counts, even though the server enforces skill slugs
  // per SPACE. Installing the same template twice consequently blew up
  // mid-install ("The skill slug X is already used in this workspace") with a
  // full rollback, and `--rename` could not help because the planner did not
  // know the node existed. This is what made that reachable at all: the failure
  // used to be deferred, because the manual sat as an unmerged proposal and did
  // not occupy its slug until someone approved it.
  if (tree.rootSkill) check("skill", tree.rootSkill.slug);
  return collisions;
};

const nodeIdentityKey = (node: Pick<PackageNode, "type" | "slug">): string =>
  `${node.type}\0${node.slug}`;

const assertPackageNodeIdentitiesUnique = (tree: PackageTree): void => {
  const seen = new Set<string>();
  for (const node of walkNodes(tree.nodes)) {
    const key = nodeIdentityKey(node);
    if (seen.has(key)) {
      throw new Error(
        `Package contains duplicate ${node.type} slug "${node.slug}". Node slugs must be unique by type within a space.`,
      );
    }
    seen.add(key);
  }
};

/** `products` → `products-2`, `products-3`, … skipping anything already taken. */
const nextFreeSlug = (slug: string, taken: ReadonlySet<string>): string => {
  for (let suffix = 2; suffix < 1000; suffix++) {
    const candidate = `${slug}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error(`Could not find a free slug for "${slug}" after 999 attempts.`);
};

/**
 * Resolve collisions by renaming, and — critically — rewrite every relation's
 * `options.targetBaseSlug` that pointed at a renamed base.
 *
 * Skipping that rewrite is a SILENT data-corruption path, not a cosmetic bug: the
 * server resolves `targetBaseSlug` against active bases in the space, so a relation
 * still naming the original slug would bind to the PRE-EXISTING foreign base that
 * caused the collision in the first place — succeeding, with the wrong target.
 */
const applyRenames = (
  tree: PackageTree,
  collisions: PlanCollision[],
  existingNodeSlugsByType: ReadonlyMap<string, ReadonlySet<string>>,
): PackageTree => {
  const takenByType = new Map<string, Set<string>>();
  for (const [type, slugs] of existingNodeSlugsByType) {
    takenByType.set(type, new Set(slugs));
  }
  for (const node of walkNodes(tree.nodes)) {
    const taken = takenByType.get(node.type) ?? new Set<string>();
    taken.add(node.slug);
    takenByType.set(node.type, taken);
  }

  const nodeRenames = new Map<string, string>();
  const baseRenames = new Map<string, string>();

  if (tree.rootSkill) {
    const taken = takenByType.get("skill") ?? new Set<string>();
    taken.add(tree.rootSkill.slug);
    takenByType.set("skill", taken);
  }

  let rootSkillRename: string | undefined;

  for (const collision of collisions) {
    // The root skill is renamed the same way, but it lives beside `nodes` rather
    // than in it, so it is resolved before the node lookup rather than through it.
    if (
      tree.rootSkill &&
      collision.nodeType === "skill" &&
      collision.slug === tree.rootSkill.slug
    ) {
      const taken = takenByType.get("skill") ?? new Set<string>();
      const renamed = nextFreeSlug(collision.slug, taken);
      taken.add(renamed);
      takenByType.set("skill", taken);
      rootSkillRename = renamed;
      collision.renamedTo = renamed;
      continue;
    }
    const node = [...walkNodes(tree.nodes)].find(
      (candidate) => candidate.type === collision.nodeType && candidate.slug === collision.slug,
    );
    if (!node) continue;
    const taken = takenByType.get(node.type) ?? new Set<string>();
    const renamed = nextFreeSlug(collision.slug, taken);
    taken.add(renamed);
    takenByType.set(node.type, taken);
    nodeRenames.set(nodeIdentityKey(node), renamed);
    if (node.type === "base") baseRenames.set(node.slug, renamed);
    collision.renamedTo = renamed;
  }

  const rewriteNode = (node: PackageNode): PackageNode => {
    const slug = nodeRenames.get(nodeIdentityKey(node)) ?? node.slug;
    if (node.type === "base") {
      return {
        ...node,
        slug,
        base: { ...node.base, fields: node.base.fields.map(rewriteFieldTarget) },
      };
    }
    if (node.type === "folder") {
      return { ...node, slug, children: node.children.map(rewriteNode) };
    }
    return { ...node, slug };
  };

  const rewriteFieldTarget = <T extends { options: { targetBaseSlug?: string } }>(field: T): T => {
    const targetBaseSlug = field.options.targetBaseSlug;
    if (!targetBaseSlug) return field;
    const renamed = baseRenames.get(targetBaseSlug);
    if (!renamed) return field;
    return { ...field, options: { ...field.options, targetBaseSlug: renamed } };
  };

  return {
    ...tree,
    nodes: tree.nodes.map(rewriteNode),
    ...(tree.rootSkill && rootSkillRename
      ? { rootSkill: { ...tree.rootSkill, slug: rootSkillRename } }
      : {}),
  };
};

const collectWarnings = (tree: PackageTree, warnings: string[]): void => {
  for (const baseNode of collectBaseNodes(tree.nodes)) {
    if (baseNode.base.reviewPolicy) {
      warnings.push(
        `Base "${baseNode.slug}" declares a reviewPolicy (${baseNode.base.reviewPolicy.kind}, ${baseNode.base.reviewPolicy.requiredApprovals} approval(s)), but reviewPolicy cannot be set when creating a Base — the target's default applies. Adjust it in the UI afterwards if needed.`,
      );
    }
  }
};

/**
 * Count what install will create, including a valid template's root Skill.
 * Callers that already validated the original tree must carry that decision
 * through slug rewrites, just as apply does, rather than validate it again.
 */
export const countTree = (
  tree: PackageTree,
  isTemplate = validateTemplate(tree).ok,
): PlanCounts => {
  const counts: PlanCounts = {
    folders: 0,
    docs: 0,
    bases: 0,
    records: 0,
    skills: 0,
    airapps: 0,
    drives: 0,
    files: 0,
  };
  for (const node of walkNodes(tree.nodes)) {
    switch (node.type) {
      case "folder":
        counts.folders++;
        break;
      case "doc":
        counts.docs++;
        break;
      case "base":
        counts.bases++;
        counts.records += node.records.length;
        break;
      case "skill":
        counts.skills++;
        counts.files += node.files.length;
        break;
      case "airapp":
        counts.airapps++;
        counts.files += node.files.length;
        break;
      case "drive":
        counts.drives++;
        counts.files += node.files.length;
        break;
      case "file":
        counts.files++;
        break;
    }
  }
  // This Skill is outside tree.nodes and apply installs it only for templates.
  if (isTemplate && tree.rootSkill) {
    counts.skills++;
    counts.files += tree.rootSkill.files.length;
  }
  // Doc images are real files in the package and real uploads on install, so the
  // file-count cap has to see them — a package could otherwise carry 5000 images
  // under a cap that only counted nodes.
  counts.files += (tree.assets ?? []).length;
  return counts;
};

/** §4: "What will this do?" — the `--dry-run` report. Creates nothing. */
export const renderPlan = (plan: InstallPlan): string => {
  const lines: string[] = [];
  lines.push(`Package: ${plan.tree.manifest.name}`);
  // CLI dry-run output has no locale context to render in — flatten to "en"
  // first, since a falsiness check on the raw iString object would never be
  // true even when every locale is blank.
  const description = iStringParse(plan.tree.manifest.description, "en");
  if (description) lines.push(`  ${description}`);
  lines.push("");
  lines.push(`Target folder: ${plan.targetFolderSlug}`);
  lines.push("");
  lines.push("Node tree:");
  for (const line of renderNodeTree(plan.tree.nodes, "  ")) lines.push(line);
  lines.push("");
  lines.push(
    `Totals: ${plan.counts.folders} folder(s), ${plan.counts.docs} doc(s), ${plan.counts.bases} base(s) with ${plan.counts.records} record(s), ${plan.counts.skills} skill(s), ${plan.counts.airapps} airapp(s), ${plan.counts.drives} drive(s), ${plan.counts.files} file(s)`,
  );

  if (plan.collisions.length > 0) {
    lines.push("");
    lines.push("Collisions:");
    for (const collision of plan.collisions) {
      lines.push(
        collision.renamedTo
          ? `  • ${collision.kind} "${collision.slug}" already exists → will be created as "${collision.renamedTo}"`
          : `  • ${collision.kind} "${collision.slug}" already exists (${collision.path})`,
      );
    }
  }
  if (plan.warnings.length > 0) {
    lines.push("");
    lines.push("Warnings:");
    for (const warning of plan.warnings) lines.push(`  • ${warning}`);
  }
  return lines.join("\n");
};

const renderNodeTree = (nodes: readonly PackageNode[], indent: string): string[] => {
  const lines: string[] = [];
  for (const node of nodes) {
    const detail =
      node.type === "base"
        ? ` (base, ${node.base.fields.length} field(s), ${node.records.length} record(s))`
        : node.type === "folder"
          ? " (folder)"
          : node.type === "doc"
            ? " (doc)"
            : node.type === "file"
              ? " (file)"
              : ` (${node.type}, ${node.files.length} file(s))`;
    lines.push(`${indent}${node.slug}${detail}`);
    if (node.type === "folder") lines.push(...renderNodeTree(node.children, `${indent}  `));
  }
  return lines;
};

/**
 * A required field the package cannot satisfy for at least one record. The
 * server rejects these — but only once it is already writing records, deep into
 * pass 4 of 5, having created everything before them.
 *
 * Real occurrence: a package whose `content-artifacts` Base declared a REQUIRED
 * attachment field (`busabase-package@1` never carries attachment bytes, so the
 * column is empty in every record) failed with `Invalid field value: 文件 is
 * required` **after creating 2,903 records**. `export` no longer produces such
 * packages, but one written by hand — or exported before that fix — still can,
 * and `install` should say so before touching the target.
 */
const findUnsatisfiableRequiredFields = (plan: InstallPlan): string[] => {
  const problems: string[] = [];
  for (const node of walkNodes(plan.tree.nodes)) {
    if (node.type !== "base") continue;
    for (const field of node.base.fields) {
      if (!field.required) continue;
      const missing = node.records.filter((record) => {
        const value = record.fields[field.slug];
        if (value === null || value === undefined || value === "") return true;
        return Array.isArray(value) && value.length === 0;
      }).length;
      if (missing === 0) continue;
      problems.push(
        `  • Base "${node.slug}", field "${field.slug}" (${field.type}) is required, but ` +
          `${missing} of ${node.records.length} record(s) carry no value for it.`,
      );
    }
  }
  return problems;
};

/**
 * Everything that would stop this plan from applying, as messages — so a dry
 * run can REPORT them and a real install can throw on them, from one source of
 * truth. Previously the checks lived only inside `assertPlanIsApplicable`,
 * which `--dry-run` returned before ever reaching: a dry run therefore printed
 * a clean-looking plan for a package that could not install at all.
 */
export const findPlanBlockers = (plan: InstallPlan, autoMerge: boolean): string[] => {
  const blockers: string[] = [];
  if (plan.collisions.some((collision) => !collision.renamedTo)) {
    const list = plan.collisions
      .filter((collision) => !collision.renamedTo)
      .map((collision) => `  • ${collision.kind} "${collision.slug}" (${collision.path})`)
      .join("\n");
    blockers.push(
      `Install would collide with content that already exists:\n${list}\n\nNothing was created. Re-run with --rename to install the colliding items under suffixed slugs (e.g. "-2"), or pick a different --into-folder.`,
    );
  }
  if (plan.requiresAutoMerge && !autoMerge) {
    blockers.push(
      'This package\'s records carry relation values, and a relation stores the ids of the records it points at — which only exist once the records are merged. Installing review-first would leave every relation empty.\n\nInstall it without asking for review: drop --require-review, or leave "Send the content for review first" off in the dashboard. Records are then created immediately. A credential that can only propose changes cannot install this package; use one with write access to the space.',
    );
  }
  const unsatisfiable = findUnsatisfiableRequiredFields(plan);
  if (unsatisfiable.length > 0) {
    blockers.push(
      `This package cannot satisfy its own required fields:\n${unsatisfiable.join("\n")}\n\nThe server rejects these while writing records, partway through the install. Re-export the package (export relaxes fields it cannot fill), or edit the Base definitions in the package to make them optional.`,
    );
  }
  return blockers;
};

/**
 * §4 + §12: without `--auto-merge` an unmerged base has no field ids to patch and no
 * records to link, so passes 2-5 cannot run. Fail fast and say exactly why.
 */
export const assertPlanIsApplicable = (plan: InstallPlan, autoMerge: boolean): void => {
  const blockers = findPlanBlockers(plan, autoMerge);
  if (blockers.length > 0) throw new Error(blockers.join("\n\n"));
};
