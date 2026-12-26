/**
 * Layout writer: the in-memory tree → a repo directory (§6.1), deterministically
 * (§6.6). "Clean diffs" is a feature: for an unchanged space, `export` twice must
 * produce byte-identical output, so re-exporting after one record edit diffs as
 * exactly one changed NDJSON line.
 *
 * Determinism rules, all enforced here:
 *   • 2-space-indented JSON with a schema-defined key order
 *   • `options` blobs (carried verbatim from the server, whose JSONB key order is
 *     not a contract) are deep key-sorted
 *   • records sorted by `key`, one per line
 *   • LF endings, trailing newline on every file
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import type { CustomAgentPrompts } from "busabase-contract/contract/node-agent-prompt-schemas";
import {
  PACKAGE_SKILL_ENTRY,
  PACKAGE_SKILL_README,
  PACKAGE_SKILL_SIDECAR_DIRS,
} from "busabase-contract/domains/package/template";
import {
  PACKAGE_ASSET_META_SUFFIX,
  PACKAGE_ASSETS_DIRNAME,
  PACKAGE_BASE_FILENAME,
  PACKAGE_CONTENT_DIRNAME,
  PACKAGE_FOLDER_META_FILENAME,
  PACKAGE_MANIFEST_FILENAME,
  PACKAGE_NODE_META_FILENAME,
  PACKAGE_NODE_META_SUFFIX,
  PACKAGE_RECORDS_FILENAME,
  type PackageBase,
  type PackageBaseField,
  type PackageManifest,
  type PackageRecordLine,
  type PackageView,
} from "busabase-contract/domains/package/types";
import { mapViewFilters } from "busabase-contract/types";
import { docAssetBytesPath } from "./doc-asset-refs";
import { serializeDoc } from "./frontmatter";
import {
  assertNoReservedNames,
  assertSafeFilePath,
  guessMimeType,
  type PackageDocAsset,
  type PackageNode,
  type PackageTree,
  planSiblingPaths,
  serializeAgentPrompts,
  sortNodes,
} from "./tree";

/** Package-relative POSIX path → bytes. The tree, rendered but not yet on disk. */
export type PackageFiles = Map<string, Buffer>;

// ── Deterministic JSON ───────────────────────────────────────────────────────

/**
 * Deep key-sort. Applied to blobs the server owns the key order of (field
 * `options`), never to arrays — `choices`, `filters`, and `sorts` are ordered data.
 */
const sortKeysDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b, "en"));
  return Object.fromEntries(entries.map(([key, item]) => [key, sortKeysDeep(item)]));
};

/** 2-space JSON + trailing LF. Key order is the insertion order of `value`. */
const toJsonFile = (value: unknown): Buffer =>
  Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");

/** Drop `undefined` so optional keys vanish rather than serializing inconsistently. */
const compact = <T extends Record<string, unknown>>(value: T): Partial<T> =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as Partial<T>;

// ── Schema-ordered serializers ───────────────────────────────────────────────

const serializeManifest = (manifest: PackageManifest): Buffer =>
  toJsonFile(
    compact({
      format: manifest.format,
      name: manifest.name,
      displayName: manifest.displayName,
      description: manifest.description || undefined,
      version: manifest.version,
      author: manifest.author,
      license: manifest.license,
      homepage: manifest.homepage,
      tags: manifest.tags.length > 0 ? manifest.tags : undefined,
      // Written last so a plain package's manifest is byte-identical to what
      // it was before templates existed — the key simply never appears.
      template: manifest.template,
    }),
  );

const serializeField = (field: PackageBaseField): Record<string, unknown> =>
  compact({
    slug: field.slug,
    name: field.name,
    type: field.type,
    required: field.required,
    position: field.position,
    options: sortKeysDeep(field.options),
    agentPrompts: serializeAgentPrompts(field.agentPrompts),
  });

const serializeView = (view: PackageView): Record<string, unknown> =>
  compact({
    slug: view.slug,
    name: view.name,
    description: view.description || undefined,
    type: view.type,
    config: compact({
      filterConjunction: view.config.filterConjunction,
      filters: mapViewFilters(view.config.filters, (filter) => ({
        fieldSlug: filter.fieldSlug,
        operator: filter.operator,
        ...(filter.value !== undefined ? { value: filter.value } : {}),
      })),
      sorts: view.config.sorts.map((sort) => ({
        direction: sort.direction,
        fieldSlug: sort.fieldSlug,
      })),
      visibleFieldSlugs: view.config.visibleFieldSlugs ?? undefined,
      fieldOrderSlugs: view.config.fieldOrderSlugs,
      hiddenFieldSlugs: view.config.hiddenFieldSlugs,
      autoShowNewFields: view.config.autoShowNewFields,
      fieldWidths: view.config.fieldWidths,
      rowHeight: view.config.rowHeight,
      groupBy: view.config.groupBy?.length ? view.config.groupBy : undefined,
      fieldSummaries: view.config.fieldSummaries,
    }),
  });

const serializeBase = (
  base: PackageBase,
  position: number | undefined,
  agentPrompts: CustomAgentPrompts | undefined,
  slug?: string,
): Buffer =>
  toJsonFile(
    compact({
      name: base.name,
      slug,
      description: base.description || undefined,
      position,
      reviewPolicy: base.reviewPolicy,
      // Before `fields`, so a reviewer reading the diff meets what the Base is
      // FOR before the column list it is made of.
      agentPrompts: serializeAgentPrompts(agentPrompts),
      fields: base.fields.map(serializeField),
      views: base.views.map(serializeView),
    }),
  );

/** One JSON object per line, sorted by `key` — determinism (§6.4). */
const serializeRecords = (records: readonly PackageRecordLine[]): Buffer => {
  const sorted = [...records].sort((a, b) => a.key.localeCompare(b.key, "en"));
  const lines = sorted.map((record) => JSON.stringify({ key: record.key, fields: record.fields }));
  return Buffer.from(lines.length > 0 ? `${lines.join("\n")}\n` : "", "utf8");
};

// ── Tree → files ─────────────────────────────────────────────────────────────

/**
 * Render a tree to package-relative paths + bytes, validating §6.3 as it goes.
 * Pure: no disk access, so the round-trip and determinism tests exercise it directly.
 */
export const renderPackageTree = (tree: PackageTree): PackageFiles => {
  const files: PackageFiles = new Map();
  files.set(PACKAGE_MANIFEST_FILENAME, serializeManifest(tree.manifest));
  renderRootSkill(tree.rootSkill, files);
  renderNodes(tree.nodes, `${PACKAGE_CONTENT_DIRNAME}/`, files);
  if (tree.rootFolder) {
    files.set(
      `${PACKAGE_CONTENT_DIRNAME}/${PACKAGE_FOLDER_META_FILENAME}`,
      toJsonFile(
        compact({
          name: tree.rootFolder.name,
          description: tree.rootFolder.description || undefined,
          agentPrompts: serializeAgentPrompts(tree.rootFolder.agentPrompts),
        }),
      ),
    );
  }
  renderDocAssets(tree.assets ?? [], files);
  return files;
};

/**
 * The root skill's files, back at the package root — NOT under `content/`.
 *
 * This asymmetry with every other node is the whole point: writing it as
 * `content/<slug>/` would produce a package whose next install created a second
 * Skill node beside the first, and each export→install cycle would add another.
 * Round-tripping through the root is what keeps exactly one copy in existence.
 */
const renderRootSkill = (rootSkill: PackageTree["rootSkill"], files: PackageFiles): void => {
  if (!rootSkill) return;
  for (const entry of rootSkill.files) {
    assertSafeFilePath(entry.path, `root skill "${rootSkill.slug}"`);
    files.set(entry.path, entry.bytes);
  }
};

/**
 * `assets/<assetId><ext>` + its `.asset.json` sidecar, for every image the Docs
 * embed. Deduped by asset id (one image in three Docs is one pair of files) and
 * emitted in a fixed order, so a re-export of an unchanged space is still
 * byte-identical (§6.6).
 */
const renderDocAssets = (assets: readonly PackageDocAsset[], files: PackageFiles): void => {
  const byId = new Map<string, PackageDocAsset>();
  for (const asset of assets) if (!byId.has(asset.assetId)) byId.set(asset.assetId, asset);

  for (const asset of [...byId.values()].sort((a, b) => a.assetId.localeCompare(b.assetId, "en"))) {
    const bytesPath = docAssetBytesPath(asset);
    // The id is generated (`ast` + base36) and the extension comes from a stored
    // file name, so this normally passes — it is here because a hand-built tree
    // must not be able to write outside `assets/`.
    assertSafeFilePath(bytesPath, `doc asset "${asset.assetId}"`);
    files.set(bytesPath, asset.bytes);
    files.set(
      `${bytesPath}${PACKAGE_ASSET_META_SUFFIX}`,
      toJsonFile(
        compact({
          assetId: asset.assetId,
          fileName: asset.fileName,
          mimeType: asset.mimeType,
          contentHash: asset.contentHash,
        }),
      ),
    );
  }
};

const renderNodes = (nodes: readonly PackageNode[], dir: string, files: PackageFiles): void => {
  const paths = planSiblingPaths(nodes);
  for (const node of sortNodes(nodes)) renderNode(node, dir, files, paths.get(node)!);
};

const renderNode = (
  node: PackageNode,
  dir: string,
  files: PackageFiles,
  pathName: string,
): void => {
  const pathSlug =
    node.type === "doc"
      ? pathName.slice(0, -3)
      : node.type === "file"
        ? pathName.slice(0, pathName.length - extname(pathName).length)
        : pathName;
  const aliasedSlug = pathSlug === node.slug ? undefined : node.slug;
  switch (node.type) {
    case "folder": {
      // `_folder.json` carries metadata, and is also how an empty folder survives git.
      const needsMeta =
        node.children.length === 0 ||
        node.description !== "" ||
        node.position !== undefined ||
        node.agentPrompts !== undefined ||
        node.name !== undefined;
      if (needsMeta) {
        files.set(
          `${dir}${pathName}/${PACKAGE_FOLDER_META_FILENAME}`,
          toJsonFile(
            compact({
              name: node.name,
              slug: aliasedSlug,
              description: node.description || undefined,
              position: node.position,
              agentPrompts: serializeAgentPrompts(node.agentPrompts),
            }),
          ),
        );
      }
      renderNodes(node.children, `${dir}${pathName}/`, files);
      return;
    }
    case "doc": {
      files.set(
        `${dir}${pathName}`,
        Buffer.from(
          serializeDoc(
            {
              name: node.name,
              slug: aliasedSlug,
              description: node.description,
              position: node.position,
              agentPrompts: node.agentPrompts,
            },
            node.body,
          ),
          "utf8",
        ),
      );
      return;
    }
    case "base": {
      files.set(
        `${dir}${pathName}/${PACKAGE_BASE_FILENAME}`,
        serializeBase(node.base, node.position, node.agentPrompts, aliasedSlug),
      );
      const records = serializeRecords(node.records);
      if (records.byteLength > 0)
        files.set(`${dir}${pathName}/${PACKAGE_RECORDS_FILENAME}`, records);
      return;
    }
    case "skill":
    case "airapp":
    case "drive": {
      const nodeDir = `${dir}${pathName}/`;
      assertNoReservedNames(
        node.files.map((entry) => entry.path),
        `${node.type} "${node.slug}"`,
        { allowFileSidecars: true },
      );
      files.set(
        `${nodeDir}${PACKAGE_NODE_META_FILENAME}`,
        toJsonFile(
          compact({
            type: node.type,
            slug: aliasedSlug,
            name: node.name,
            description: node.description || undefined,
            position: node.position,
            agentPrompts: serializeAgentPrompts(node.agentPrompts),
          }),
        ),
      );
      for (const entry of [...node.files].sort((a, b) => a.path.localeCompare(b.path, "en"))) {
        assertSafeFilePath(entry.path, `${node.type} "${node.slug}"`);
        files.set(`${nodeDir}${entry.path}`, entry.bytes);
      }
      return;
    }
    case "file": {
      assertSafeFilePath(pathName, `file node "${node.slug}"`);
      files.set(`${dir}${pathName}`, node.bytes);
      // The sidecar only exists when it carries something the filename can't.
      const hasMeta =
        aliasedSlug !== undefined ||
        pathName !== node.fileName ||
        node.mimeType !== guessMimeType(pathName) ||
        pathName.toLowerCase().endsWith(".md") ||
        node.name !== node.fileName ||
        node.description !== "" ||
        node.position !== undefined ||
        node.agentPrompts !== undefined;
      if (hasMeta) {
        files.set(
          `${dir}${pathName}${PACKAGE_NODE_META_SUFFIX}`,
          toJsonFile(
            compact({
              type: pathName.toLowerCase().endsWith(".md") ? "file" : undefined,
              slug: aliasedSlug,
              fileName: pathName !== node.fileName ? node.fileName : undefined,
              mimeType: node.mimeType !== guessMimeType(pathName) ? node.mimeType : undefined,
              name: node.name,
              description: node.description || undefined,
              position: node.position,
              agentPrompts: serializeAgentPrompts(node.agentPrompts),
            }),
          ),
        );
      }
      return;
    }
  }
};

// ── Files → disk ─────────────────────────────────────────────────────────────

export interface WritePackageOptions {
  /**
   * Remove an existing `content/`, `assets/` and manifest first, so a re-export
   * never leaves stale files. `assets/` is in that list for the same reason
   * `content/` is: an image deleted from a Doc must stop being shipped, or the
   * package would keep growing and the git diff would stop reflecting the space.
   */
  clean?: boolean;
}

/** Write rendered files under `outDir`, creating directories as needed. */
export const writePackageFiles = async (
  files: PackageFiles,
  outDir: string,
  options: WritePackageOptions = {},
): Promise<void> => {
  if (options.clean) {
    await rm(join(outDir, PACKAGE_CONTENT_DIRNAME), { recursive: true, force: true });
    await rm(join(outDir, PACKAGE_ASSETS_DIRNAME), { recursive: true, force: true });
    await rm(join(outDir, PACKAGE_MANIFEST_FILENAME), { force: true });
    // The root skill is subject to the same rule as `content/`: a reference doc
    // deleted from the Skill node must stop being shipped. Left behind, it would
    // reappear on the next install as guidance the author had already removed.
    await rm(join(outDir, PACKAGE_SKILL_ENTRY), { force: true });
    await rm(join(outDir, PACKAGE_SKILL_README), { force: true });
    for (const dirName of PACKAGE_SKILL_SIDECAR_DIRS) {
      await rm(join(outDir, dirName), { recursive: true, force: true });
    }
  }
  for (const [filePath, bytes] of [...files].sort(([a], [b]) => a.localeCompare(b, "en"))) {
    const target = join(outDir, filePath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
};

/** Render + write in one step — what `export` calls. */
export const writePackageTree = async (
  tree: PackageTree,
  outDir: string,
  options: WritePackageOptions = {},
): Promise<PackageFiles> => {
  const files = renderPackageTree(tree);
  await writePackageFiles(files, outDir, options);
  return files;
};
