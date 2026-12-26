import { join } from "node:path";
import type { SpaceIndexFs } from "./space-index.js";

/**
 * Pointer skills: a small local `SKILL.md` that says where something in Busabase lives
 * and how to read it, and holds none of its content.
 *
 * Two commands write them — `skill space` (one per space, `./space-skill.ts`) and
 * `skill link` (one per Skill node, `./skill-link.ts`). They differ in what the file
 * says and in how they recognise their own files; everything that touches the disk is
 * the same, and lives here once: never through a symlink, never over a file this CLI
 * did not write without `--force`, and a rename removes the file under the old name.
 */

/** What identifies a pointer: `key` is what it points at, `name` the folder it lives in. */
export interface PointerIdentity {
  key: string;
  name: string;
}

/** Reads a file back; `null` means "not one of ours". */
export type ReadPointer = (content: string) => PointerIdentity | null;

export interface FoundPointer {
  path: string;
  dir: string;
  marker: PointerIdentity;
}

export interface PointerWriteResult {
  path: string;
  status: "written" | "unchanged" | "skipped" | "failed";
  reason?: string;
  /** Pointers at the same thing under an older name that this write replaced. */
  replaced?: string[];
}

/** Pointers in `dirs`, optionally only those at `key`. */
export function findPointers(input: {
  dirs: readonly string[];
  read: ReadPointer;
  key?: string;
  fs: SpaceIndexFs;
}): FoundPointer[] {
  const found: FoundPointer[] = [];
  for (const dir of input.dirs) {
    for (const entry of input.fs.listDir(dir)) {
      if (input.fs.isSymlink(join(dir, entry))) continue;
      const path = join(dir, entry, "SKILL.md");
      if (input.fs.isSymlink(path)) continue;
      const content = input.fs.readFile(path);
      const marker = content === undefined ? null : input.read(content);
      if (!marker || marker.name !== entry) continue;
      if (input.key === undefined || marker.key === input.key) found.push({ path, dir, marker });
    }
  }
  return found;
}

/** Write `<dir>/<name>/SKILL.md` into each directory. */
export function writePointer(input: {
  dirs: readonly string[];
  read: ReadPointer;
  key: string;
  name: string;
  content: string;
  force: boolean;
  /** How to describe a same-named pointer at something else, e.g. "another space's skill". */
  otherLabel: string;
  fs: SpaceIndexFs;
}): PointerWriteResult[] {
  const { fs } = input;
  const content = input.content.endsWith("\n") ? input.content : `${input.content}\n`;

  /** The skill was renamed at its source: the pointer under the old name goes. */
  const withReplaced = (dir: string): { replaced?: string[] } => {
    const old = findPointers({ dirs: [dir], read: input.read, key: input.key, fs })
      .filter((file) => file.marker.name !== input.name)
      .map((file) => file.path);
    // The new pointer is in place already; a leftover is untidy, not wrong.
    const replaced = removeFiles(old, fs);
    return replaced.length > 0 ? { replaced } : {};
  };

  return input.dirs.map((dir): PointerWriteResult => {
    const path = join(dir, input.name, "SKILL.md");
    if (fs.isSymlink(join(dir, input.name)) || fs.isSymlink(path)) {
      return { path, status: "failed", reason: "refusing to write through a symlink" };
    }
    if (fs.exists(path)) {
      const existing = fs.readFile(path);
      const marker = existing === undefined ? null : input.read(existing);
      const ours = marker?.key === input.key;
      if (!ours && !input.force) {
        return {
          path,
          status: "skipped",
          reason: marker
            ? `${input.otherLabel} (${marker.key}) already uses the name "${input.name}" there; pass --force to replace it`
            : `a skill called "${input.name}" that busabase-cli did not write is already there; pass --force to replace it, or --dir to install elsewhere`,
        };
      }
      if (ours && existing === content) return { path, status: "unchanged", ...withReplaced(dir) };
    }
    try {
      fs.write(path, content);
    } catch (error) {
      return {
        path,
        status: "failed",
        reason: `could not write it: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    return { path, status: "written", ...withReplaced(dir) };
  });
}

/** Delete the pointers at `key` (under any name) from `dirs`. Returns what was removed. */
export function removePointers(input: {
  dirs: readonly string[];
  read: ReadPointer;
  key: string;
  fs: SpaceIndexFs;
}): string[] {
  return removeFiles(
    findPointers(input).map((file) => file.path),
    input.fs,
  );
}

const removeFiles = (paths: readonly string[], fs: SpaceIndexFs): string[] =>
  paths.filter((path) => {
    try {
      fs.removeSkillFile(path);
      return true;
    } catch {
      return false; // leave it
    }
  });
