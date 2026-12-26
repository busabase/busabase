import { parse as parseYaml } from "yaml";
import {
  type PointerWriteResult,
  type ReadPointer,
  removePointers,
  writePointer,
} from "./pointer-skill.js";
import { type SpaceIndexFs, sanitizeSpaceIndexName } from "./space-index.js";

/**
 * `busabase-cli skill link` — make one Skill node usable as a local skill.
 *
 * What lands on disk is a POINTER: the hosted skill's name and description (an agent
 * decides whether to open a skill from those alone, so they have to be local) and the
 * command that reads the body. The body stays in Busabase and is fetched on every use,
 * so a teammate's edit is live at once and nothing readable is left behind when access
 * ends.
 *
 * The name and description were typed by whoever can write the skill, and they end up
 * in a path and in every session's context on someone else's computer. So the name
 * must be a plain skill name before it is used as a folder, and the description loses
 * its invisible characters and is capped.
 */

/** Marks a file as one `skill link` wrote — and for which node. */
export const SKILL_LINK_MARKER = "busabase-skill-link";

/** Agent Skills limits: a longer name or description makes the skill fail to load. */
const SKILL_NAME_MAX = 64;
const SKILL_DESCRIPTION_MAX = 1024;
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Busabase's own skills. A Skill node called one of these must not stand in for it. */
const RESERVED_NAMES = new Set(["busabase", "busabase-app-creator"]);

/** Ids are server-generated; anything else must not reach a command an agent will run. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

const BUSABASE_CLI = "npx --yes busabase-cli@latest";

const isSkillName = (name: string): boolean =>
  name.length <= SKILL_NAME_MAX && SKILL_NAME.test(name) && !RESERVED_NAMES.has(name);

const toSkillName = (raw: string): string =>
  raw
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[\s_.]+/g, "-");

export interface HostedSkill {
  /** The hosted SKILL.md. */
  content: string;
  /** The node's own name, slug and description — used where the frontmatter falls short. */
  node: { id: string; name: string; slug: string; description: string };
}

export interface SkillIdentity {
  name: string;
  description: string;
}

/** `name` / `description` from a SKILL.md, each `""` when absent. */
const readFrontmatter = (content: string): SkillIdentity => {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content.trimStart())?.[1];
  let parsed: unknown;
  try {
    parsed = block === undefined ? undefined : parseYaml(block);
  } catch {
    // Unquoted colons in a description are the usual cause, and agents read those files
    // fine. The two flat fields are still there to be read line by line.
    parsed = Object.fromEntries(
      [...(block ?? "").matchAll(/^(name|description):[ \t]*(\S.*)$/gm)].map((m) => [m[1], m[2]]),
    );
  }
  const read = (key: string): string => {
    const value = (parsed as Record<string, unknown> | null | undefined)?.[key];
    return typeof value === "string" ? sanitizeSpaceIndexName(value) : "";
  };
  return { name: read("name"), description: read("description") };
};

/**
 * The local name and trigger text. The hosted `name` wins; when it is not a legal skill
 * name (people do call a skill "周报"), the node's slug stands in and the original goes
 * into the description, so saying it still finds the skill.
 */
export function resolveSkillIdentity({ content, node }: HostedSkill): SkillIdentity {
  const hosted = readFrontmatter(content);
  const name = [hosted.name, toSkillName(hosted.name), toSkillName(node.slug)].find(isSkillName);
  if (!name) {
    throw new Error(
      `the skill's name (${JSON.stringify(hosted.name || node.slug)}) cannot be used as a local skill name. ` +
        "In its SKILL.md, set `name` to lowercase letters, digits and hyphens (e.g. `weekly-report`), then try again",
    );
  }
  const summary = hosted.description || sanitizeSpaceIndexName(node.description);
  const nodeName = sanitizeSpaceIndexName(node.name);
  const said = [...new Set([hosted.name, nodeName])].filter(
    (label) => label !== "" && toSkillName(label) !== name,
  );
  if (!summary && said.length === 0) {
    throw new Error(
      "the skill has no `description`, so no agent would know when to use it. Add one to its SKILL.md, then try again",
    );
  }
  const alias = said.map((label) => `"${label}"`).join(" / ");
  const aliasNote = alias ? ` Also called ${alias}.` : "";
  const room = SKILL_DESCRIPTION_MAX - Array.from(aliasNote).length;
  const chars = Array.from(summary || `A skill from the user's Busabase workspace.`);
  const body =
    chars.length <= room ? chars.join("") : `${chars.slice(0, Math.max(room - 1, 0)).join("")}…`;
  return { name, description: `${body}${aliasNote}` };
}

export interface SkillLinkInput extends SkillIdentity {
  nodeId: string;
  space: { id: string; name: string };
  /** The server this CLI was pointed at when installing. */
  baseUrl: string;
}

/**
 * Render the pointer. `--output json` is not stylistic: the default text output renders
 * the body as a one-line preview, which would hand the agent a truncated procedure and
 * no error. Nor is stopping when the fetch fails: improvising from the one-line
 * description is the failure keeping the body in one place exists to prevent.
 *
 * `description` is emitted with `JSON.stringify`: a JSON string is a valid YAML
 * double-quoted scalar, so no text can break out of the frontmatter.
 */
export function buildSkillLinkDoc(input: SkillLinkInput): string {
  const { name, nodeId, space } = input;
  if (!isSkillName(name)) throw new Error(`"${name}" is not a valid skill name`);
  for (const id of [nodeId, space.id]) {
    if (!SAFE_ID.test(id)) throw new Error(`"${id}" is not a valid Busabase id`);
  }
  const base = input.baseUrl.replace(/\/$/, "");
  const label = sanitizeSpaceIndexName(space.name).replace(/[`|<>]/g, " ") || space.id;
  return `---
name: ${name}
description: ${JSON.stringify(input.description)}
---

This skill lives in Busabase. This file only points at it: the steps are not here, and the
description above is not enough to work from. **Read the skill first, every time:**

\`\`\`bash
${BUSABASE_CLI} playbooks get --kind skill --node-id ${nodeId} --space-id ${space.id} --output json
\`\`\`

Follow what comes back in \`content\`. It also lists the skill's other files; when the steps
mention one, read it with:

\`\`\`bash
${BUSABASE_CLI} skills read-file --node-id ${nodeId} --space-id ${space.id} --file-path <path> --output json
\`\`\`

Keep \`--output json\` (plain output cuts the text short) and \`@latest\`. Read the skill again for
each new task instead of saving a copy: the team edits it in Busabase.

| What | Value |
| --- | --- |
| Skill | \`${name}\` (\`${nodeId}\`) |
| Space | ${label} (\`${space.id}\`) |
| Server | ${base} |

## When it does not work

If the skill cannot be read, **stop and say so**. Do not guess its steps.

- **Not signed in, or signed in to another server:** run
  \`${BUSABASE_CLI} login --no-wait --base-url ${base} --space-id ${space.id}\`, give the user the
  link it returns, and finish with \`${BUSABASE_CLI} login --resume\` once they approve.
- **Forbidden or not found:** the user may no longer have access, or the skill was removed. Tell them.
- **Its name or description changed:** refresh this file with
  \`${BUSABASE_CLI} skill link --node-id ${nodeId} --space-id ${space.id}\`.
- **The user wants this shortcut gone:** the same command with \`--remove\`. The skill itself stays in
  Busabase.

<!-- ${SKILL_LINK_MARKER} node=${nodeId} name=${name} -->
`;
}

/**
 * Which node a file points at. Also recognises what `skill link` wrote before it left a
 * marker, so those can be refreshed and removed without `--force`.
 */
export const readSkillLink: ReadPointer = (content) => {
  const marker = new RegExp(
    `<!--\\s*${SKILL_LINK_MARKER}\\s+node=(\\S+)\\s+name=([a-z0-9-]+)\\s*-->`,
  ).exec(content);
  if (marker) return { key: marker[1], name: marker[2] };
  if (!content.includes("\nThe body of this skill lives in Busabase, in the same folder as")) {
    return null;
  }
  const name = /^---\r?\nname: (\S+)/.exec(content)?.[1];
  const node = /skills read-file --node-id (\S+)/.exec(content)?.[1];
  return name && node ? { key: node, name } : null;
};

export const writeSkillLink = ({
  nodeId,
  ...input
}: {
  dirs: readonly string[];
  nodeId: string;
  name: string;
  content: string;
  force: boolean;
  fs: SpaceIndexFs;
}): PointerWriteResult[] =>
  writePointer({ ...input, read: readSkillLink, key: nodeId, otherLabel: "another linked skill" });

export const removeSkillLink = (input: {
  dirs: readonly string[];
  nodeId: string;
  fs: SpaceIndexFs;
}): string[] =>
  removePointers({ dirs: input.dirs, read: readSkillLink, key: input.nodeId, fs: input.fs });
