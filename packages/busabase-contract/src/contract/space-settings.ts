import { oc } from "@orpc/contract";
import { z } from "zod";
import { SPACE_MEMBER_LEVELS } from "../access-control/api-key-level";
import {
  SPACE_SKILL_DISPLAY_NAME_MAX,
  SpaceSkillNameSchema,
  SpaceSkillSchema,
} from "./space-skill";

/**
 * Creating a space and setting it up — the owner/admin decisions behind "make a space,
 * say what it is, give it a short name, let people join". Cloud only.
 *
 * Every write takes a `manage`-level key, the level sign-in shows a person before they approve it: a join
 * address lets people outside the space in. Reading takes any key of a member.
 *
 * Pure zod, no logic / db imports. The Cloud server mounts these exact definitions and
 * the CLI builds its commands from them.
 */

/** Longest space description; anyone with an invite link can read it. */
export const SPACE_DESCRIPTION_MAX_LENGTH = 200;

/**
 * Only `name`: it is all the web's own create dialog sends. The web route also accepts a
 * `slug`, but only to ignore it for older clients — a new space is on the Free plan, which
 * has no custom address, so it is addressed by its id. `space-settings` changes that later.
 */
export const CreateSpaceApiInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .describe("Display name of the new space, as people will see it in the space switcher."),
});
export type CreateSpaceApiInput = z.infer<typeof CreateSpaceApiInputSchema>;

/** The space just created. Dates are ISO strings at this boundary. */
export const CreatedSpaceApiVOSchema = z.object({
  id: z
    .string()
    .describe("Space id. Send it as `x-busabase-space` to work in this space with the same key."),
  name: z.string(),
  /** A new space has no custom address yet, so this is its id. */
  slug: z.string(),
  createdAt: z.string().describe("ISO 8601 timestamp."),
  url: z.string().describe("The space's home page, to open in a browser."),
  joinAddress: z
    .object({ url: z.string(), enabled: z.boolean() })
    .describe(
      "Where people outside the space can join, and whether that is on. A new space starts with it off: `PUT /space-settings/join-link` turns it on.",
    ),
});
export type CreatedSpaceApiVO = z.infer<typeof CreatedSpaceApiVOSchema>;

export const SpaceSettingsVOSchema = z.object({
  spaceId: z.string(),
  name: z.string(),
  slug: z.string(),
  /** Empty when none is set. */
  description: z.string(),
  /** Whether the key's owner is an owner or admin, who may change these. */
  canManage: z.boolean(),
  /** What people type after `/` in their agent, or `null` when there is none. */
  skill: SpaceSkillSchema.nullable(),
  /** The short join address, or `null` while it is off. */
  joinLink: z
    .object({
      url: z.string(),
      requiresApproval: z.boolean(),
      useCount: z.number(),
    })
    .nullable(),
  /** What a plain member may do with content they can see, before anything is shared with them. */
  memberPermissionLevel: z.enum(SPACE_MEMBER_LEVELS),
  /** `open`: members see everything not restricted on its own. `restricted`: only what they made or were given. */
  nodeVisibilityMode: z.enum(["open", "restricted"]),
});
export type SpaceSettingsVO = z.infer<typeof SpaceSettingsVOSchema>;

export const UpdateSpaceSettingsInputSchema = z
  .object({
    name: z.string().trim().min(1).max(255).optional().describe("The space's display name."),
    slug: z
      .string()
      .trim()
      .min(1)
      .max(63)
      .optional()
      .describe(
        "The name in the space's web address, and in its join address: short enough to say aloud, such as `acme`. Lowercase letters, numbers and hyphens; unique; not a reserved word.",
      ),
    description: z
      .string()
      .trim()
      .max(SPACE_DESCRIPTION_MAX_LENGTH)
      .optional()
      .describe(
        "What the space is for. Anyone with an invite link can read it; an empty string clears it.",
      ),
    skillName: SpaceSkillNameSchema.optional().describe(
      "The short name people type after `/` in their agent.",
    ),
    skillDisplayName: z
      .string()
      .trim()
      .max(SPACE_SKILL_DISPLAY_NAME_MAX)
      // Something visible: the skill itself drops control characters.
      .regex(/[^\p{Cc}\s]/u)
      .optional()
      .describe("What people call that skill. Defaults to the space's name."),
    memberPermissionLevel: z
      .enum(SPACE_MEMBER_LEVELS)
      .optional()
      .describe(
        "What members may do by default with content they can see. `write`: changes take effect at once. `changeRequest`: every change and every new item waits for approval. `read`: no changes. Owners and admins keep full access, whoever created something still manages it, and a grant on a node can give one person or group more.",
      ),
    nodeVisibilityMode: z
      .enum(["open", "restricted"])
      .optional()
      .describe(
        "What members see by default. `open`: everything except nodes with restricted access. `restricted`: only what they created or were given access to.",
      ),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined), {
    message:
      "Give at least one of name, slug, description, skillName, skillDisplayName, memberPermissionLevel or nodeVisibilityMode.",
  });
export type UpdateSpaceSettingsInput = z.output<typeof UpdateSpaceSettingsInputSchema>;

export const SetSpaceJoinLinkInputSchema = z.object({
  enabled: z.boolean().describe("On lets people outside the space ask to join, or join."),
  requiresApproval: z
    .boolean()
    .optional()
    .describe(
      "Whether an owner or admin approves each person. Omit to keep the current setting; a link turned on for the first time requires approval.",
    ),
});
export type SetSpaceJoinLinkInput = z.output<typeof SetSpaceJoinLinkInputSchema>;

const ErrorResponseSchema = z.object({ error: z.string() });

const errors = {
  UNAUTHORIZED: { status: 401, message: "Unauthorized", data: ErrorResponseSchema },
  FORBIDDEN: { status: 403, message: "Forbidden", data: ErrorResponseSchema },
} as const;

/** Changing the address can also lose to a rule or to another space. */
const addressErrors = {
  BAD_REQUEST: { status: 400, message: "Bad Request", data: ErrorResponseSchema },
  CONFLICT: { status: 409, message: "Conflict", data: ErrorResponseSchema },
} as const;

export const cloudSpacesRoutes = {
  /**
   * There is no session fallback: in a browser, the web's own "New space" runs the same
   * creation. This route exists for keys, and its gates are what make it safe to offer
   * one — see the server's `requireSpaceCreationApiKey`. Withheld from MCP.
   */
  create: oc
    .route({
      method: "POST",
      path: "/spaces",
      tags: ["Spaces"],
      summary: "Create a space",
      description:
        "Creates a new space owned by the Agent key's owner, with the same quota as creating one in the web app (a Free account owns one space; a paid plan raises or removes the limit). Requires an Agent key that is `manage`-level and not bound to a space: a `write` key is refused with 403 and told how to get a manage key, and so is a key bound to one space. Browser sessions are not accepted. A reached quota is 403 with `data.code` `USAGE_LIMIT_EXCEEDED`. Every creation is recorded with the user, the key, the IP address, and the user agent. Then send the returned `id` as `x-busabase-space` to work in the new space with the same key. A new space is on the Free plan and addressed by its id; on a Pro or Enterprise plan, `slug` in `PATCH /space-settings` gives it a short address.",
      successDescription: "The new space. The key's owner is its owner.",
      spec: (operation) => ({ ...operation, security: [{ bearerAuth: [] }] }),
    })
    .errors(errors)
    .input(CreateSpaceApiInputSchema)
    .output(CreatedSpaceApiVOSchema),
};

export const cloudSpaceSettingsRoutes = {
  get: oc
    .route({
      method: "GET",
      path: "/space-settings",
      tags: ["Space settings"],
      summary: "Get the space's name, description, short name, join link and member permissions",
      description:
        "What the space in `x-busabase-space` is called and described as, the short name its members' agents use, its join address while that is on, and what members may do and see by default. Any member may read it.",
      successDescription: "The space's settings.",
      spec: (operation) => ({ ...operation, security: [{ bearerAuth: [] }] }),
    })
    .errors(errors)
    .output(SpaceSettingsVOSchema),
  update: oc
    .route({
      method: "PATCH",
      path: "/space-settings",
      tags: ["Space settings"],
      summary: "Change the space's name, address, description, short name or member permissions",
      description:
        "Changes only the fields sent. Needs an owner or admin with a `manage`-level Agent key. The description is public to anyone holding an invite link. `slug` is the space's web address and needs a Pro or Enterprise plan: 403 carries the upgrade link, 409 means another space has it. The previous address redirects to the new one until another space takes it. `memberPermissionLevel` and `nodeVisibilityMode` change what every member can do and see, from the next request on: an agent asks the user first. Every change is recorded with the user and the key.",
      successDescription: "The space's settings after the change.",
      spec: (operation) => ({ ...operation, security: [{ bearerAuth: [] }] }),
    })
    .errors({ ...errors, ...addressErrors })
    .input(UpdateSpaceSettingsInputSchema)
    .output(SpaceSettingsVOSchema),
  setJoinLink: oc
    .route({
      method: "PUT",
      path: "/space-settings/join-link",
      tags: ["Space settings"],
      summary: "Turn the space's join address on or off",
      description:
        "On, anyone with the address can join as a member, after approval unless `requiresApproval` is false; a link turned on for the first time requires approval. Off, the address stops working at once. Needs an owner or admin with a `manage`-level Agent key. This opens the space to people outside it: an agent asks the user first. Every change is recorded with the user and the key.",
      successDescription: "The space's settings after the change, with the join address.",
      spec: (operation) => ({ ...operation, security: [{ bearerAuth: [] }] }),
    })
    .errors(errors)
    .input(SetSpaceJoinLinkInputSchema)
    .output(SpaceSettingsVOSchema),
};
