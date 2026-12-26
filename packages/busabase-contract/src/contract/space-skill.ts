import { oc } from "@orpc/contract";
import { z } from "zod";

/**
 * Space skill — the one named skill a space admin publishes for their space
 * ("南风 skill", invoked as `/nanfeng`). Cloud only.
 *
 * An admin sets a name, a display name and one sentence under Connect agents →
 * Invite teammates. A member's agent installs it with `busabase-cli skill space`: a small
 * local POINTER skill whose frontmatter carries that name, and whose body only
 * says which space it is and how to read it. Everything that changes — the
 * space's tables, its team skills, its rules — is read at use time with the
 * caller's own credential (`busabase-cli space overview`), never baked into a
 * local file and never served from an unauthenticated URL.
 *
 * A space without one has no skill: nothing is generated in its place.
 *
 * Pure zod, no logic / db imports. The name rules live here so the server that
 * accepts a name and the CLI that turns it into a directory agree on it.
 */

/** Lowercase letters, digits and single hyphens — what an Agent Skills `name` allows. */
export const SPACE_SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SPACE_SKILL_NAME_MIN = 2;
export const SPACE_SKILL_NAME_MAX = 40;
export const SPACE_SKILL_DISPLAY_NAME_MAX = 40;
export const SPACE_SKILL_DESCRIPTION_MAX = 200;

/**
 * Names a space skill may not take: Busabase's own skills, and the
 * `busabase-space-*` names the retired per-space index used (the CLI deletes
 * marker-carrying files there, so a space skill must never live under one).
 */
export const isReservedSpaceSkillName = (name: string): boolean =>
  name === "busabase" || name.startsWith("busabase-");

/** Why a name is not a valid space skill name, or `null` when it is. */
export const spaceSkillNameProblem = (name: string): "length" | "format" | "reserved" | null => {
  if (name.length < SPACE_SKILL_NAME_MIN || name.length > SPACE_SKILL_NAME_MAX) return "length";
  if (!SPACE_SKILL_NAME_PATTERN.test(name)) return "format";
  if (isReservedSpaceSkillName(name)) return "reserved";
  return null;
};

export const SpaceSkillNameSchema = z
  .string()
  .trim()
  .superRefine((name, ctx) => {
    const problem = spaceSkillNameProblem(name);
    if (problem === "length") {
      ctx.addIssue({
        code: "custom",
        message: `The skill name must be ${SPACE_SKILL_NAME_MIN}–${SPACE_SKILL_NAME_MAX} characters.`,
      });
    } else if (problem === "format") {
      ctx.addIssue({
        code: "custom",
        message:
          "The skill name may only use lowercase letters, digits and single hyphens (e.g. `nanfeng`), and must start and end with a letter or digit.",
      });
    } else if (problem === "reserved") {
      ctx.addIssue({
        code: "custom",
        message: "`busabase` and names starting with `busabase-` are reserved.",
      });
    }
  });

/** Plain one-line text: no control characters, collapsed whitespace. */
const oneLine = (max: number) =>
  z
    .string()
    .transform((value) =>
      value
        .replace(/\p{Cc}/gu, " ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .pipe(z.string().max(max));

export const SpaceSkillSchema = z.object({
  /** Directory and frontmatter `name`: what the user types after `/`. */
  name: z.string(),
  /** What people call it ("南风 skill"). */
  displayName: z.string(),
  /** One sentence: what this space is for. May be empty. */
  description: z.string(),
});
export type SpaceSkill = z.infer<typeof SpaceSkillSchema>;

export const UpdateSpaceSkillInputSchema = z.object({
  name: SpaceSkillNameSchema,
  displayName: oneLine(SPACE_SKILL_DISPLAY_NAME_MAX).pipe(z.string().min(1)),
  description: oneLine(SPACE_SKILL_DESCRIPTION_MAX).default(""),
});
export type UpdateSpaceSkillInput = z.input<typeof UpdateSpaceSkillInputSchema>;

export const SpaceSkillVOSchema = z.object({
  spaceId: z.string(),
  /** `null`: the admin has not created one — and then the space has no skill. */
  skill: SpaceSkillSchema.nullable(),
  updatedAt: z.string().nullable(),
});
export type SpaceSkillVO = z.infer<typeof SpaceSkillVOSchema>;

/** A new space's first name, given once by its owner through their agent. */
export const NameNewSpaceInputSchema = UpdateSpaceSkillInputSchema.pick({
  name: true,
  displayName: true,
});
export type NameNewSpaceInput = z.output<typeof NameNewSpaceInputSchema>;

export const NameNewSpaceVOSchema = z.object({
  spaceId: z.string(),
  spaceName: z.string(),
  skillName: z.string(),
});
export type NameNewSpaceVO = z.infer<typeof NameNewSpaceVOSchema>;

const ErrorResponseSchema = z.object({ error: z.string() });

/**
 * Cloud's `/api/v1/space-skill`, relative like every cloud route. Exported so the
 * Cloud server mounts these exact definitions (`oc.prefix("/api/v1")`).
 *
 * Creating or changing the skill is an admin decision made in the web settings, not
 * something an agent does on the way past. The one write here is the exception for a
 * space that has no team yet: its owner tells their agent what to call it, once.
 */
export const cloudSpaceSkillRoutes = {
  get: oc
    .route({
      method: "GET",
      path: "/space-skill",
      tags: ["Space skill"],
      summary: "Get the space's skill",
      description:
        "The named skill a space admin published for this space (Connect agents → Invite teammates), or `skill: null` when there is none. Any member may read it. `busabase-cli skill space` installs it as a local pointer skill.",
      successDescription: "This space's skill settings, or `skill: null`.",
      spec: (operation) => ({ ...operation, security: [{ bearerAuth: [] }] }),
    })
    .errors({
      UNAUTHORIZED: { status: 401, message: "Unauthorized", data: ErrorResponseSchema },
      FORBIDDEN: { status: 403, message: "Forbidden", data: ErrorResponseSchema },
    })
    .output(SpaceSkillVOSchema),
  nameNew: oc
    .route({
      method: "POST",
      path: "/space-skill/name-new-space",
      tags: ["Space skill"],
      summary: "Name a brand-new space, once",
      description:
        "Sets the display name and the skill of the space in `x-busabase-space` to the name its owner just gave. Works once, for the space created at sign-up, within 24 hours, with a write-level key of its owner. Otherwise it answers 409 and changes nothing: an owner or admin names the space on the web, at `/space-setup`. `busabase-cli skill space --set-name` calls it.",
      successDescription: "The space's new name and skill name.",
      spec: (operation) => ({ ...operation, security: [{ bearerAuth: [] }] }),
    })
    .errors({
      UNAUTHORIZED: { status: 401, message: "Unauthorized", data: ErrorResponseSchema },
      FORBIDDEN: { status: 403, message: "Forbidden", data: ErrorResponseSchema },
      CONFLICT: { status: 409, message: "Conflict", data: ErrorResponseSchema },
    })
    .input(NameNewSpaceInputSchema)
    .output(NameNewSpaceVOSchema),
};
