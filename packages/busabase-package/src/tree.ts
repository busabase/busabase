/**
 * The in-memory `busabase-package@1` tree — the shape both `layout-read` (repo dir
 * → tree) and `layout-write` (space subtree → tree → repo dir) speak, and that
 * `plan`/`apply` consume. Plus the format's shared validation rules (§6.3).
 */
import { extname } from "node:path";
import type { CustomAgentPrompts } from "busabase-contract/contract/node-agent-prompt-schemas";
import {
  PACKAGE_BASE_FILENAME,
  PACKAGE_FOLDER_META_FILENAME,
  PACKAGE_MANIFEST_FILENAME,
  PACKAGE_NODE_META_FILENAME,
  PACKAGE_NODE_META_SUFFIX,
  PACKAGE_RECORDS_FILENAME,
  type PackageBase,
  type PackageFileTreeNodeType,
  type PackageManifest,
  type PackageRecordLine,
} from "busabase-contract/domains/package/types";

/**
 * A node's scenario prompts in a fixed key order — determinism (§6.6).
 *
 * Written through instead of spread verbatim because the list reaches the writer
 * from two directions: hand-authored on disk (whatever order the author typed)
 * and via a zod parse (schema order). Without this, re-exporting an unchanged
 * package would diff on key order alone.
 *
 * `intent` is omitted when absent rather than defaulted to `"change"` here — the
 * schema owns that default, and writing it out would silently rewrite every
 * author's file on the first round trip.
 */
export const serializeAgentPrompts = (
  prompts: CustomAgentPrompts | undefined,
): Record<string, unknown>[] | undefined =>
  prompts?.length
    ? prompts.map((prompt) => ({
        key: prompt.key,
        ...(prompt.intent ? { intent: prompt.intent } : {}),
        label: prompt.label,
        body: prompt.body,
      }))
    : undefined;

/** A file carried verbatim inside a skill/airapp/drive, or a `file` node's bytes. */
export interface PackageFileEntry {
  /** Node-relative POSIX path, e.g. `scripts/extract.py`. */
  path: string;
  bytes: Buffer;
}

interface PackageNodeCommon {
  slug: string;
  name: string;
  description: string;
  /** Sibling order. Absent → alphabetical by slug. `export` always writes it. */
  position: number | undefined;
  /**
   * This node's scenario Agent prompts — "log a customer visit", not an API
   * restatement — carried in its sidecar so they survive export → install.
   *
   * Absent means "the author wrote none", and the installed node falls back to
   * its node type's default prompts: the behaviour of every package written
   * before the field existed. Never `[]` from a read — an empty sidecar list is
   * normalised away, because "set, and deliberately empty" is not a distinction
   * the on-disk format needs to carry.
   */
  agentPrompts?: CustomAgentPrompts;
}

export interface PackageFolderNode extends PackageNodeCommon {
  type: "folder";
  children: PackageNode[];
}

export interface PackageDocNode extends PackageNodeCommon {
  type: "doc";
  body: string;
}

export interface PackageBaseNode extends PackageNodeCommon {
  type: "base";
  base: PackageBase;
  records: PackageRecordLine[];
}

export interface PackageFileTreeNode extends PackageNodeCommon {
  type: PackageFileTreeNodeType;
  files: PackageFileEntry[];
}

export interface PackageFileNode extends PackageNodeCommon {
  type: "file";
  /** Original filename incl. extension — the asset's stored name (`report.pdf`). */
  fileName: string;
  mimeType: string;
  bytes: Buffer;
}

export type PackageNode =
  | PackageFolderNode
  | PackageDocNode
  | PackageBaseNode
  | PackageFileTreeNode
  | PackageFileNode;

/**
 * One image a Doc body embeds, carried with the package so it survives the move
 * to another host.
 *
 * A Doc is exported as its markdown body, and that body references images by
 * ASSET (`![](/api/assets/{assetId}/raw)`). Asset ids are host-local, so the
 * bytes have to travel too — and they cannot travel as `file` nodes (that would
 * add junk nodes beside the Doc) or inside a node's subtree (a single image may
 * be referenced by several Docs). They travel package-wide, keyed by the SOURCE
 * asset id, which is exactly what install needs to build its old→new id map.
 */
export interface PackageDocAsset {
  /** The id on the host this was exported from — what the Doc bodies reference. */
  assetId: string;
  /** Original file name, e.g. `architecture.png`. */
  fileName: string;
  mimeType: string;
  /** `sha256:<hex>` when the source host reported one. */
  contentHash?: string;
  bytes: Buffer;
}

/**
 * The package root's `SKILL.md` and its sidecar directories, lifted out of the
 * repo root — the piece that makes a package also an Agent Skill.
 *
 * It is deliberately NOT one of `nodes`: everything under `content/` maps to a
 * node the author laid out, whereas this is assembled from files that live
 * beside `content/` and lands as a Skill node the installer creates. Keeping it
 * separate is also what stops the round trip from duplicating it — export lifts
 * this node back to the root instead of writing it under `content/`.
 */
export interface PackageRootSkill {
  /** Node slug for the installed Skill node; taken from the manifest name. */
  slug: string;
  name: string;
  description: string;
  /** `SKILL.md` plus anything under `references/`, `agents/`, `scripts/`. */
  files: PackageFileEntry[];
}

/**
 * `content/_folder.json` — metadata for the folder the package installs AS, not a
 * node inside it. Install names the new folder after it, uses its description,
 * and puts its agent prompts on that folder; export writes the source folder's
 * own name, description and prompts back here.
 */
export interface PackageRootFolder {
  name?: string;
  description: string;
  agentPrompts?: CustomAgentPrompts;
}

export interface PackageTree {
  manifest: PackageManifest;
  /** Top-level nodes under `content/`. */
  nodes: PackageNode[];
  /** Absent when `content/_folder.json` is. */
  rootFolder?: PackageRootFolder;
  /**
   * Present when the package root carries a `SKILL.md` (§5.1). Absent for a
   * plain package — which is the majority and stays byte-identical.
   */
  rootSkill?: PackageRootSkill;
  /**
   * Bytes for the images the `content/` Docs embed, deduped by source asset id.
   * Optional because a package with no Doc images carries none — an absent
   * `assets/` directory and an empty one mean the same thing.
   */
  assets?: PackageDocAsset[];
}

// ── Validation (§6.3) ────────────────────────────────────────────────────────

/**
 * Every creatable node type's slug is `/^[a-z0-9-]+$/` across the whole API
 * (`docs.create`, `files.create`, `createFileTreeInputSchema`, `createBaseInputSchema`,
 * and the `nodes.createChangeRequest` create op all agree). Kebab-case is a strict
 * subset of "cross-platform-safe filename", so enforcing it here delivers §6.3's
 * filename-safety guarantee AND guarantees the slug is installable.
 */
export const NODE_SLUG_PATTERN = /^[a-z0-9-]+$/;

export const assertSafeNodeSlug = (slug: string, context: string): void => {
  if (!NODE_SLUG_PATTERN.test(slug)) {
    throw new Error(
      `Invalid slug "${slug}" (${context}). Slugs must be lowercase letters, digits, and hyphens only (a-z, 0-9, -) — that keeps them safe as file names on every OS and valid for the Busabase API. Rename it, e.g. "${suggestSlug(slug)}".`,
    );
  }
};

/** Best-effort kebab-case suggestion for an offending slug. */
export const suggestSlug = (value: string): string => {
  const suggestion = value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return suggestion || "renamed";
};

export interface PackagePathNode {
  slug: string;
  type: PackageNode["type"];
  fileName?: string;
}

/** Allocate paths without changing the node identities carried in sidecars. */
export const planSiblingPaths = <T extends PackagePathNode>(
  nodes: readonly T[],
): Map<T, string> => {
  const identity = new Set<string>();
  const natural = new Map<T, { stem: string; extension: string }>();
  for (const node of nodes) {
    assertSafeNodeSlug(node.slug, `${node.type} node`);
    const key = `${node.type}:${node.slug}`;
    if (identity.has(key))
      throw new Error(`Two ${node.type} nodes have the same slug "${node.slug}".`);
    identity.add(key);
    const originalExtension = node.type === "file" ? extname(node.fileName ?? "") : "";
    const extension =
      node.type === "doc"
        ? ".md"
        : node.type === "file" && originalExtension
          ? /^\.[a-z0-9]+$/i.test(originalExtension)
            ? originalExtension
            : ".bin"
          : "";
    natural.set(node, { stem: node.slug, extension });
  }
  // Reserve every natural path first, so an alias never steals a real sibling's
  // path (account-research-skill may already be a separate node).
  const reserved = new Set(
    [...natural.values()].map(({ stem, extension }) => `${stem}${extension}`.toLowerCase()),
  );
  const used = new Set<string>();
  const paths = new Map<T, string>();
  const ordered = [...nodes].sort((a, b) => {
    const priority = (type: PackageNode["type"]) =>
      type === "base" ? 0 : type === "folder" ? 1 : 2;
    return (
      priority(a.type) - priority(b.type) ||
      a.type.localeCompare(b.type) ||
      a.slug.localeCompare(b.slug)
    );
  });
  for (const node of ordered) {
    const { stem, extension } = natural.get(node)!;
    let name = `${stem}${extension}`;
    if (used.has(name.toLowerCase()) || (node.type === "file" && isReservedPackageFilename(name))) {
      let suffix = 1;
      do {
        name = `${stem}-${node.type}${suffix === 1 ? "" : `-${suffix}`}${extension}`;
        suffix += 1;
      } while (used.has(name.toLowerCase()) || reserved.has(name.toLowerCase()));
    }
    used.add(name.toLowerCase());
    paths.set(node, name);
  }
  return paths;
};

/** Characters and shapes that break a git checkout on macOS/Windows (§6.3). */
const UNSAFE_PATH_CHARS = /[/\\:*?"<>|]/;

/**
 * Safety for paths *inside* a file-tree node, which are carried verbatim and are
 * NOT slugs. Applied on export, because these become real files in a git repo.
 */
export const assertSafeFilePath = (filePath: string, context: string): void => {
  for (const segment of filePath.split("/")) {
    if (!segment) {
      throw new Error(`Invalid file path "${filePath}" (${context}): empty path segment.`);
    }
    if (UNSAFE_PATH_CHARS.test(segment)) {
      throw new Error(
        `Invalid file path "${filePath}" (${context}): the segment "${segment}" contains a character that is illegal in a file name on Windows or macOS (/ \\ : * ? " < > |). Rename the file.`,
      );
    }
    // Windows silently strips a TRAILING dot or space when a file is created,
    // so an archived "foo." would come back as "foo" on checkout there — a
    // real cross-OS hazard. A LEADING dot has no such problem: it is the
    // ordinary hidden-file convention (.gitignore, .env, .eslintrc, …) and
    // checks out identically everywhere, so it must not be rejected here —
    // real AirApp source trees are full of them.
    if (/[. ]$/.test(segment)) {
      throw new Error(
        `Invalid file path "${filePath}" (${context}): the segment "${segment}" ends with a dot or space, which does not survive a checkout on every OS. Rename the file.`,
      );
    }
  }
};

/**
 * macOS and Windows checkouts are case-insensitive: two siblings differing only by
 * case collapse into one file on clone, silently losing content.
 */
export const assertNoSiblingCaseCollisions = (names: readonly string[], context: string): void => {
  const seenByLower = new Map<string, string>();
  for (const name of names) {
    const lower = name.toLowerCase();
    const existing = seenByLower.get(lower);
    if (existing !== undefined && existing !== name) {
      throw new Error(
        `Sibling name collision (${context}): "${existing}" and "${name}" differ only by case. macOS and Windows treat them as the same file, so one would silently overwrite the other on checkout. Rename one.`,
      );
    }
    seenByLower.set(lower, name);
  }
};

/** Names the format interprets — a node's own content may not use them at its root. */
export const isReservedPackageFilename = (name: string): boolean =>
  name === PACKAGE_MANIFEST_FILENAME ||
  name === PACKAGE_NODE_META_FILENAME ||
  name === PACKAGE_FOLDER_META_FILENAME ||
  name === PACKAGE_BASE_FILENAME ||
  name === PACKAGE_RECORDS_FILENAME ||
  name.endsWith(PACKAGE_NODE_META_SUFFIX);

/**
 * A skill/drive/airapp's ROOT may not contain a name the format interprets. Deeper
 * levels are unrestricted — inside a recognized file-tree node nothing is read.
 */
export const assertNoReservedNames = (
  filePaths: readonly string[],
  context: string,
  options: { allowFileSidecars?: boolean } = {},
): void => {
  for (const filePath of filePaths) {
    const [rootName, ...rest] = filePath.split("/");
    // A recognized file-tree directory carries verbatim content; suffix-based
    // sidecars there (e.g. Vite's tsconfig.node.json) are ordinary files.
    const verbatimSidecar =
      options.allowFileSidecars && rootName.endsWith(PACKAGE_NODE_META_SUFFIX);
    if (rest.length === 0 && isReservedPackageFilename(rootName) && !verbatimSidecar) {
      throw new Error(
        `Reserved file name at the root of ${context}: "${rootName}" is part of the package format, so it cannot also be this node's own content. Rename it (e.g. "${renameReserved(rootName)}"), or move it into a subdirectory — names are only interpreted at the node's root.`,
      );
    }
  }
};

const renameReserved = (name: string): string => {
  const ext = extname(name);
  return ext ? `${name.slice(0, -ext.length)}-file${ext}` : `${name}-file`;
};

// ── Ordering (§6.3: position when present, else alphabetical) ────────────────

export const compareNodes = (a: PackageNode, b: PackageNode): number => {
  if (a.position !== undefined && b.position !== undefined && a.position !== b.position) {
    return a.position - b.position;
  }
  if (a.position !== undefined && b.position === undefined) return -1;
  if (a.position === undefined && b.position !== undefined) return 1;
  return a.slug.localeCompare(b.slug, "en");
};

export const sortNodes = (nodes: readonly PackageNode[]): PackageNode[] =>
  [...nodes].sort(compareNodes);

/** `getting-started` → `Getting Started`; the default name for a folder with no `_folder.json`. */
export const humanizeSlug = (slug: string): string =>
  slug
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

// ── MIME ─────────────────────────────────────────────────────────────────────

/**
 * Extension → mime type, which decides one thing that matters: a text file goes
 * INLINE into a file-tree create, and anything else has to be uploaded as an
 * asset first (see `isTextMimeType`). Getting it wrong on a source file means
 * the app's own code takes the binary path — it needs an upload endpoint to
 * install at all, and it lands as an opaque blob rather than something a
 * reviewer or an agent can read.
 *
 * The module-flavoured JavaScript and TypeScript extensions are here because
 * real projects use them: `scripts/setup.mjs` is the ordinary name for a Node
 * script, and installing kelly-email surfaced exactly that gap.
 */
const MIME_BY_EXT: Record<string, string> = {
  ".css": "text/css",
  ".csv": "text/csv",
  ".gif": "image/gif",
  ".htm": "text/html",
  ".html": "text/html",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".cjs": "text/javascript",
  ".cts": "text/typescript",
  ".js": "text/javascript",
  ".jsx": "text/javascript",
  ".mjs": "text/javascript",
  ".mts": "text/typescript",
  ".json": "application/json",
  ".md": "text/markdown",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".py": "text/x-python",
  ".svg": "image/svg+xml",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".txt": "text/plain",
  ".webp": "image/webp",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
};

export const guessMimeType = (filePath: string): string =>
  MIME_BY_EXT[extname(filePath).toLowerCase()] ?? "application/octet-stream";

/** Text-ish content can go inline in a file-tree create; anything else needs an asset upload. */
export const isTextMimeType = (mimeType: string): boolean =>
  mimeType.startsWith("text/") || mimeType === "application/json" || mimeType === "image/svg+xml";

// ── Traversal ────────────────────────────────────────────────────────────────

export const walkNodes = function* (nodes: readonly PackageNode[]): Generator<PackageNode> {
  for (const node of nodes) {
    yield node;
    if (node.type === "folder") yield* walkNodes(node.children);
  }
};

export const collectBaseNodes = (nodes: readonly PackageNode[]): PackageBaseNode[] =>
  [...walkNodes(nodes)].filter((node): node is PackageBaseNode => node.type === "base");

export type { PackageManifest, PackageBase, PackageRecordLine };
