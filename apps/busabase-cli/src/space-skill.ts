import { dirname, isAbsolute, join, resolve } from "node:path";
import { type SpaceSkill, spaceSkillNameProblem } from "busabase-contract/contract/space-skill";
import {
  candidateSkillsDirs,
  dedupeByRealpath,
  discoverHomeBusabaseSkillDirs,
  homeSkillsDirs,
  looksLikeInstruction,
  matchesInstructionPattern,
  type SpaceIndexFs,
  sanitizeSpaceIndexName,
  spaceIndexLabel,
  tencentAgentSkillsDirs,
} from "./space-index.js";

/**
 * `busabase-cli skill space` — install the space skill a space admin published.
 *
 * A space has a skill only when its admin creates one (Connect agents → Invite teammates):
 * a name (`nanfeng`), a display name ("南风 skill") and one sentence. What lands on
 * disk is a POINTER with that name: which space, which server, and how to read it.
 * It names none of the space's contents. The tables, the team's skills and the
 * space's rules change; a local copy of them would go stale and could leak with a
 * repository, so the pointer tells the agent to read them at use time with
 * `busabase-cli space overview` — through the user's own credential, which is also
 * what decides what they may see.
 *
 * A space without a skill gets nothing, and a pointer this command installed earlier
 * for a space whose admin has since removed the skill is deleted on the next run.
 *
 * Pure or filesystem-injected, like `space-index.ts`, so the rules are testable.
 */

/** Marks a file as one this command wrote — and for which space. */
export const SPACE_SKILL_MARKER = "busabase-space-skill";

/** Agent Skills cap `description` at 1024 characters; beyond it the skill fails to load. */
export const SPACE_SKILL_DESCRIPTION_LIMIT = 1024;

const BUSABASE_CLI = "npx --yes busabase-cli@latest";

const clip = (text: string, max: number): string => {
  const chars = Array.from(text);
  return chars.length <= max
    ? text
    : `${chars
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
};

export interface SpaceSkillPointerInput {
  skill: SpaceSkill;
  space: { id: string; name: string; slug: string | null };
  /** The server this CLI was pointed at when installing. */
  baseUrl: string;
}

/** A display name or label fit for a skill's frontmatter: cleaned, short, never an order. */
const safeLabel = (raw: string, fallback: string, max = 40): string => {
  const cleaned = sanitizeSpaceIndexName(raw);
  return cleaned && !looksLikeInstruction(cleaned) ? clip(cleaned, max) : fallback;
};

/** The admin's one sentence, cleaned; dropped if it reads like an order to the agent. */
const safeSummary = (raw: string): string => {
  const cleaned = clip(sanitizeSpaceIndexName(raw), 200);
  return cleaned && !matchesInstructionPattern(cleaned) ? cleaned : "";
};

/**
 * The trigger text. An agent decides whether to open a skill from this alone, so it
 * names the slash command, the display name and the space, and says what the space
 * is for in the admin's own words.
 */
export function buildSpaceSkillDescription(input: SpaceSkillPointerInput): string {
  const { skill } = input;
  const space = safeLabel(spaceIndexLabel(input.space), input.space.id);
  const displayName = safeLabel(skill.displayName, skill.name);
  const summary = safeSummary(skill.description);
  const said = displayName === space ? `"${space}"` : `"${displayName}" or "${space}"`;
  const text = `${displayName}: the user's Busabase workspace "${space}"${summary ? ` — ${summary.replace(/[.。]$/u, "")}` : ""}. Use it when the user types /${skill.name}, says ${said}, or asks to look up, record or update anything kept there, in any language. It reads and writes that workspace live through busabase-cli.`;
  return clip(text, SPACE_SKILL_DESCRIPTION_LIMIT);
}

/**
 * The whole SKILL.md. The description is emitted with `JSON.stringify`: a JSON string
 * is a valid YAML double-quoted scalar, so no name can break the frontmatter.
 */
export function buildSpaceSkillDoc(input: SpaceSkillPointerInput): string {
  const { skill, space } = input;
  if (spaceSkillNameProblem(skill.name)) {
    throw new Error(`"${skill.name}" is not a valid space skill name`);
  }
  const label = safeLabel(spaceIndexLabel(space), space.id, 80);
  const displayName = safeLabel(skill.displayName, skill.name);
  const base = input.baseUrl.replace(/\/$/, "");
  const id = space.id;
  return `---
name: ${skill.name}
description: ${JSON.stringify(buildSpaceSkillDescription(input))}
---

# ${displayName} — Busabase workspace "${label}"

This skill connects you to one Busabase workspace (a "space"). It holds no data of its own:
everything in the space is read live, with the user's own sign-in, so they only ever see what
they are allowed to see.

| What | Value |
| --- | --- |
| Space | ${label} (\`${id}\`) |
| Server | ${base} |

## 1. Read the space first — every time

\`\`\`bash
${BUSABASE_CLI} space overview --space-id ${id}
\`\`\`

It prints the space's rules (written by its managers — follow them) and its tables, folders,
apps, team skills, workflows and forms with their ids, as they are right now. Do this at the
start of each task: the space changes, this file does not.

## 2. Do the work with busabase-cli

Use the **busabase** skill if it is installed — it is the full manual. Without it,
\`${BUSABASE_CLI} skill\` prints it. Add \`--space-id ${id}\` to every command for this space, so
the user's other spaces are never touched (\`busabase-cli\` below is short for
\`${BUSABASE_CLI}\` when it is not installed):

- Find something: \`busabase-cli search --query "<words>" --space-id ${id}\`
- Read a table: \`busabase-cli bases get --base-id <id> --space-id ${id}\`, then its records
- Follow a team skill from the overview:
  \`busabase-cli playbooks get --kind skill --node-id <id> --space-id ${id}\`
- Writes go in as change requests: merged at once with write access, otherwise queued for review.

## 3. When it does not work

- **Not signed in, or the sign-in expired:** run
  \`${BUSABASE_CLI} login --no-wait --base-url ${base} --space-id ${id}\` and give the user the
  link it returns; once they approve, finish with \`${BUSABASE_CLI} login --resume\`.
- **Forbidden / not a member:** the user is not (or no longer) in this space. Tell them; an admin
  of "${label}" can let them back in.
- **The skill changed:** the space's admins own its name and wording. Refresh this file with
  \`${BUSABASE_CLI} skill space --space ${id}\` (it also removes it if the admins deleted the skill).

<!-- ${SPACE_SKILL_MARKER} space=${id} name=${skill.name} -->
`;
}

export interface SpaceSkillMarker {
  spaceId: string;
  name: string;
}

export function readSpaceSkillMarker(content: string): SpaceSkillMarker | null {
  const match = new RegExp(
    `<!--\\s*${SPACE_SKILL_MARKER}\\s+space=(\\S+)\\s+name=([a-z0-9-]+)\\s*-->`,
  ).exec(content);
  return match ? { spaceId: match[1], name: match[2] } : null;
}

// ── Where it goes ────────────────────────────────────────────────────────────

/**
 * Where `skill space` installs. An explicit directory means exactly that one.
 * Otherwise: beside every user-level `busabase/SKILL.md` (Claude Code, Codex,
 * `~/.agents`), plus the skills folder of WorkBuddy and of CodeBuddy whenever that
 * agent is installed (its config folder exists) — the pointer works without the
 * busabase skill, since it runs the CLI through `npx`.
 * Never a project's `./.claude/skills`: that is often committed, and the pointer
 * carries a space id. With nowhere found, `~/.claude/skills`, the same default
 * `skill install` uses.
 */
export function resolveSpaceSkillDirs(input: {
  explicit?: string;
  cwd: string;
  home: string;
  fs: SpaceIndexFs;
  vars?: Readonly<Record<string, string | undefined>>;
}): string[] {
  if (input.explicit) {
    return [isAbsolute(input.explicit) ? input.explicit : resolve(input.cwd, input.explicit)];
  }
  const tencent = tencentAgentSkillsDirs({ home: input.home, vars: input.vars }).filter((dir) =>
    input.fs.exists(dirname(dir)),
  );
  const dirs = dedupeByRealpath([...discoverHomeBusabaseSkillDirs(input), ...tencent], input.fs);
  return dirs.length > 0 ? dirs : [join(input.home, ".claude", "skills")];
}

/** Every directory a pointer could already be in — for refresh, rename and removal. */
export function searchSpaceSkillDirs(input: {
  cwd: string;
  home: string;
  fs: SpaceIndexFs;
  extra?: readonly string[];
}): string[] {
  return dedupeByRealpath(
    [
      ...candidateSkillsDirs(input.cwd, input.home),
      ...homeSkillsDirs(input.home),
      ...(input.extra ?? []),
    ],
    input.fs,
  );
}

export interface FoundSpaceSkill {
  path: string;
  dir: string;
  marker: SpaceSkillMarker;
}

/** Pointers this command wrote, found by marker (never through a symlink). */
export function findSpaceSkillFiles(input: {
  dirs: readonly string[];
  spaceId?: string;
  fs: SpaceIndexFs;
}): FoundSpaceSkill[] {
  const found: FoundSpaceSkill[] = [];
  for (const dir of input.dirs) {
    for (const entry of input.fs.listDir(dir)) {
      if (input.fs.isSymlink(join(dir, entry))) continue;
      const path = join(dir, entry, "SKILL.md");
      if (input.fs.isSymlink(path)) continue;
      const content = input.fs.readFile(path);
      const marker = content === undefined ? null : readSpaceSkillMarker(content);
      if (!marker || marker.name !== entry) continue;
      if (input.spaceId === undefined || marker.spaceId === input.spaceId) {
        found.push({ path, dir, marker });
      }
    }
  }
  return found;
}

export interface SpaceSkillWriteResult {
  path: string;
  status: "written" | "unchanged" | "skipped" | "failed";
  reason?: string;
  /** This space's pointers under an older name (the admin renamed it) that this write replaced. */
  replaced?: string[];
}

/**
 * Write `<dir>/<name>/SKILL.md` into each directory. No-clobber like `skill install`:
 * a file carrying our marker for this same space is ours to refresh; anything else at
 * that name — a hand-written skill, another space's pointer — needs `--force`.
 */
export function writeSpaceSkill(input: {
  dirs: readonly string[];
  spaceId: string;
  name: string;
  content: string;
  force: boolean;
  fs: SpaceIndexFs;
}): SpaceSkillWriteResult[] {
  const { fs } = input;
  const content = input.content.endsWith("\n") ? input.content : `${input.content}\n`;
  return input.dirs.map((dir): SpaceSkillWriteResult => {
    const path = join(dir, input.name, "SKILL.md");
    if (fs.isSymlink(join(dir, input.name)) || fs.isSymlink(path)) {
      return { path, status: "failed", reason: "refusing to write through a symlink" };
    }
    if (fs.exists(path)) {
      const existing = fs.readFile(path);
      const marker = existing === undefined ? null : readSpaceSkillMarker(existing);
      const ours = marker?.spaceId === input.spaceId;
      if (!ours && !input.force) {
        return {
          path,
          status: "skipped",
          reason: marker
            ? `another space's skill (${marker.spaceId}) already uses the name "${input.name}" there; pass --force to replace it`
            : `a skill called "${input.name}" that busabase-cli did not write is already there; pass --force to replace it, or --dir to install elsewhere`,
        };
      }
      if (ours && existing === content) {
        return { path, status: "unchanged", ...withReplaced(dir) };
      }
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

  /** The admin renamed the skill: this space's pointer under the old name goes. */
  function withReplaced(dir: string): { replaced?: string[] } {
    const replaced: string[] = [];
    for (const old of findSpaceSkillFiles({ dirs: [dir], spaceId: input.spaceId, fs })) {
      if (old.marker.name === input.name) continue;
      try {
        fs.removeSkillFile(old.path);
        replaced.push(old.path);
      } catch {
        // The new pointer is in place; a leftover is untidy, not wrong.
      }
    }
    return replaced.length > 0 ? { replaced } : {};
  }
}

/** Delete this space's pointers (any name) from `dirs`. Returns what was removed. */
export function removeSpaceSkill(input: {
  dirs: readonly string[];
  spaceId: string;
  fs: SpaceIndexFs;
}): string[] {
  const removed: string[] = [];
  for (const file of findSpaceSkillFiles(input)) {
    try {
      input.fs.removeSkillFile(file.path);
      removed.push(file.path);
    } catch {
      // leave it
    }
  }
  return removed;
}
