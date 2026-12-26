import { oc } from "@orpc/contract";
import { z } from "zod";

/**
 * Integrations — external tools (Notion, Linear, Sentry, any remote MCP server,
 * or a mailbox over IMAP/SMTP) a person or a space connected once in Busabase,
 * which any agent holding a Busabase credential can then use. Busabase keeps
 * the provider's token (or the mailbox's app password) and makes the call; the
 * agent never sees it. Cloud only (see the Integrations
 * spec in the Busabase Cloud app).
 *
 * Pure zod, no logic / db imports — the Cloud server mounts these exact
 * definitions (`oc.prefix("/api/v1")`), and the CLI and the MCP catalog are
 * built from them.
 */

export const IntegrationScopeSchema = z.enum(["personal", "space"]);
export type IntegrationScope = z.infer<typeof IntegrationScopeSchema>;

/** `email`: a mailbox signed in with its address and app password (授权码); Busabase runs its tools itself. */
export const IntegrationAuthTypeSchema = z.enum(["oauth", "headers", "none", "email"]);
export type IntegrationAuthType = z.infer<typeof IntegrationAuthTypeSchema>;

/**
 * - `pending`: an OAuth connect was started and not finished.
 * - `active`: usable.
 * - `needs_reauth`: the provider rejected the stored grant; someone has to connect again.
 * - `error`: the last check failed for another reason (`lastError` says which).
 */
export const IntegrationStatusSchema = z.enum(["pending", "active", "needs_reauth", "error"]);
export type IntegrationStatus = z.infer<typeof IntegrationStatusSchema>;

/** What an agent addresses an integration by: lowercase letters, digits and dashes. */
export const IntegrationSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(48)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "Use lowercase letters, numbers, and dashes");

/** One integration as an agent sees it. Never carries a credential. */
export const AgentIntegrationVOSchema = z.object({
  slug: z.string(),
  name: z.string(),
  scope: IntegrationScopeSchema,
  status: IntegrationStatusSchema,
  /** Set when `status` is not `active`: what is wrong and who can fix it, in plain words. */
  statusMessage: z.string().nullable(),
  /** Number of tools seen the last time Busabase listed them; `null` before the first listing. */
  toolCount: z.number().int().nullable(),
  /** Whether the credential making this request may call its tools. */
  canCall: z.boolean(),
});
export type AgentIntegrationVO = z.infer<typeof AgentIntegrationVOSchema>;

/** A ready-made integration nobody here has connected yet; pass `provider` to `integrations connect`. */
export const AvailableIntegrationVOSchema = z.object({
  provider: z.string(),
  name: z.string(),
  description: z.string(),
  /** `oauth`: the person approves access at the provider. `headers`: the person pastes a token into Busabase. `email`: the person enters a mailbox address and its app password (授权码) into Busabase. */
  signIn: z.enum(["oauth", "headers", "email"]),
});
export type AvailableIntegrationVO = z.infer<typeof AvailableIntegrationVOSchema>;

export const ListAgentIntegrationsVOSchema = z.object({
  integrations: z.array(AgentIntegrationVOSchema),
  /** Ready-made integrations not connected yet. Any other remote MCP server can be connected by URL. */
  available: z.array(AvailableIntegrationVOSchema).default([]),
  /** Where a person connects more. */
  settingsUrl: z.string(),
});
export type ListAgentIntegrationsVO = z.infer<typeof ListAgentIntegrationsVOSchema>;

export const IntegrationToolVOSchema = z.object({
  name: z.string(),
  /** With `detail: "summary"`, only its first line. */
  description: z.string().nullable(),
  /**
   * The tool's JSON Schema for `arguments`, as the provider published it.
   * Left out with `detail: "summary"`; always present otherwise.
   */
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  readOnly: z.boolean().nullable(),
});
export type IntegrationToolVO = z.infer<typeof IntegrationToolVOSchema>;

/** `full` (the default): every tool with its input schema. `summary`: name and the first line of its description, no schema. */
export const IntegrationToolsDetailSchema = z.enum(["full", "summary"]);
export type IntegrationToolsDetail = z.infer<typeof IntegrationToolsDetailSchema>;

export const ListIntegrationToolsInputSchema = z.object({
  slug: IntegrationSlugSchema,
  scope: IntegrationScopeSchema.optional(),
  tool: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .optional()
    .describe(
      "Return only this tool, with its full input schema. Unknown: 404 naming the closest tool names.",
    ),
  detail: IntegrationToolsDetailSchema.optional().describe(
    '"summary": every tool\'s name and the first line of its description, without input schemas — to pick one before reading it with `tool`. Default "full".',
  ),
});
export type ListIntegrationToolsInput = z.infer<typeof ListIntegrationToolsInputSchema>;

export const ListIntegrationToolsVOSchema = z.object({
  integration: AgentIntegrationVOSchema,
  tools: z.array(IntegrationToolVOSchema),
  /**
   * The detail the server applied. Absent from servers older than `tool` /
   * `detail`, which ignore both and return every tool in full — a client can
   * then filter itself (see `selectIntegrationTools`).
   */
  detail: IntegrationToolsDetailSchema.optional(),
  /** Tools the integration has in total, before `tool` narrowed the list. */
  total: z.number().int().optional(),
});
export type ListIntegrationToolsVO = z.infer<typeof ListIntegrationToolsVOSchema>;

/** First non-empty line of a tool description, trimmed; null when there is none. */
export const summarizeToolDescription = (description: string | null | undefined): string | null => {
  const line = description
    ?.split(/\r?\n/)
    .map((part) => part.trim())
    .find(Boolean);
  return line ?? null;
};

const editDistance = (a: string, b: string): number => {
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0] as number;
    previous[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = previous[j] as number;
      previous[j] = Math.min(
        above + 1,
        (previous[j - 1] as number) + 1,
        diagonal + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      diagonal = above;
    }
  }
  return previous[b.length] as number;
};

/**
 * Up to `max` tool names close to `wanted`: containing it (or contained in it),
 * sharing a word (`list_issues` ~ `issues_search`), or a few typos away.
 * Closest first. Empty when nothing is close — never the whole list.
 */
export const closeToolNames = (wanted: string, names: readonly string[], max = 5): string[] => {
  const target = wanted.trim().toLowerCase();
  const words = new Set(target.split(/[^a-z0-9]+/).filter((word) => word.length > 2));
  const scored: { name: string; score: number }[] = [];
  for (const name of names) {
    const lower = name.toLowerCase();
    const distance = editDistance(target, lower);
    let score = Number.POSITIVE_INFINITY;
    if (lower.includes(target) || target.includes(lower)) score = 0;
    else if (distance <= Math.max(2, Math.floor(target.length / 4))) score = distance;
    else if (lower.split(/[^a-z0-9]+/).some((word) => words.has(word))) score = 10 + distance;
    if (Number.isFinite(score)) scored.push({ name, score });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name))
    .slice(0, max)
    .map((entry) => entry.name);
};

/**
 * Apply `tool` / `detail` to a full tool list. Shared by the server and by the
 * CLI, which applies it itself when an older server ignored both parameters.
 * `missing` means `tool` named no tool; `closeNames` are the nearest ones.
 */
export const selectIntegrationTools = <T extends IntegrationToolVO>(
  tools: readonly T[],
  options: { tool?: string; detail?: IntegrationToolsDetail },
):
  | { missing: false; tools: IntegrationToolVO[]; total: number }
  | { missing: true; closeNames: string[]; total: number } => {
  const total = tools.length;
  const wanted = options.tool?.trim();
  if (wanted) {
    const match = tools.find((tool) => tool.name === wanted);
    if (!match) {
      return {
        missing: true,
        closeNames: closeToolNames(
          wanted,
          tools.map((tool) => tool.name),
        ),
        total,
      };
    }
    // One named tool is read to be called: always in full.
    return { missing: false, tools: [{ ...match }], total };
  }
  if (options.detail === "summary") {
    return {
      missing: false,
      tools: tools.map((tool) => ({
        name: tool.name,
        description: summarizeToolDescription(tool.description),
        readOnly: tool.readOnly,
      })),
      total,
    };
  }
  return { missing: false, tools: [...tools], total };
};

/** The 404 message for a `tool` the integration does not have. */
export const missingToolMessage = (
  integrationName: string,
  tool: string,
  closeNames: readonly string[],
): string =>
  `${integrationName} has no tool named "${tool}".${
    closeNames.length > 0 ? ` Closest: ${closeNames.map((name) => `"${name}"`).join(", ")}.` : ""
  } List them all with integrations tools and detail "summary".`;

export const CallIntegrationToolInputSchema = z.object({
  slug: IntegrationSlugSchema,
  tool: z.string().trim().min(1).max(256),
  arguments: z.record(z.string(), z.unknown()).default({}),
  scope: IntegrationScopeSchema.optional(),
});
export type CallIntegrationToolInput = z.infer<typeof CallIntegrationToolInputSchema>;

export const CallIntegrationToolVOSchema = z.object({
  integration: z.object({ slug: z.string(), scope: IntegrationScopeSchema }),
  tool: z.string(),
  /** The provider's MCP result content blocks, unchanged. */
  content: z.array(z.record(z.string(), z.unknown())),
  structuredContent: z.record(z.string(), z.unknown()).nullable(),
  /** The provider reported the call as failed (its own error, not Busabase's). */
  isError: z.boolean(),
});
export type CallIntegrationToolVO = z.infer<typeof CallIntegrationToolVOSchema>;

export const ConnectIntegrationInputSchema = z
  .object({
    /** A ready-made integration from `available` (or an existing one's slug, to reconnect it), e.g. `linear`. */
    provider: z.string().trim().toLowerCase().min(1).max(64).optional(),
    /** Any other remote MCP server, by URL. */
    serverUrl: z.string().trim().url().max(2048).optional(),
    /** Display name for a server given by URL; defaults to its host name. */
    name: z.string().trim().min(1).max(80).optional(),
    /** `personal` (default) belongs to the person; `space` is shared and needs a space owner or admin. */
    scope: IntegrationScopeSchema.default("personal"),
  })
  .refine((input) => Boolean(input.provider) !== Boolean(input.serverUrl), {
    message: "Pass exactly one of provider or serverUrl",
  });
export type ConnectIntegrationInput = z.infer<typeof ConnectIntegrationInputSchema>;

export const ConnectIntegrationLinkVOSchema = z.object({
  /** `connected`: already usable, nothing to do. `link`: a person must open `connectUrl`. */
  status: z.enum(["connected", "link"]),
  /** The name to use with `integrations tools` / `integrations call` once connected. */
  slug: z.string(),
  name: z.string(),
  scope: IntegrationScopeSchema,
  /** A Busabase page (not the provider's) where the person signs in and approves. Only they can use it. */
  connectUrl: z.string().nullable(),
  expiresAt: z.string().nullable(),
  /** What to tell the person, in plain words. */
  message: z.string(),
});
export type ConnectIntegrationLinkVO = z.infer<typeof ConnectIntegrationLinkVOSchema>;

const ErrorBodySchema = z.object({ error: z.string() });

const errors = {
  UNAUTHORIZED: { status: 401, message: "Unauthorized", data: ErrorBodySchema },
  FORBIDDEN: { status: 403, message: "Forbidden", data: ErrorBodySchema },
  NOT_FOUND: { status: 404, message: "Not Found", data: ErrorBodySchema },
};

const callErrors = {
  ...errors,
  BAD_GATEWAY: { status: 502, message: "Bad Gateway", data: ErrorBodySchema },
  CONFLICT: { status: 409, message: "Conflict", data: ErrorBodySchema },
};

const securedOperation = <T extends object>(operation: T) => ({
  ...operation,
  security: [{ bearerAuth: [] }],
});

const SCOPE_NOTE =
  "Personal integrations belong to the person behind the credential and are left out for a key bound to one space; space integrations need membership of the space in `x-busabase-space`. When the same `slug` exists in both, the personal one is used unless `scope` says `space`.";

export const cloudIntegrationsRoutes = {
  list: oc
    .route({
      method: "GET",
      path: "/integrations",
      tags: ["Integrations"],
      summary: "List the external tools this credential can use through Busabase",
      description: `Tools (Notion, Linear, Sentry, any remote MCP server, a mailbox) the person or the space connected in Busabase. Use \`integrations tools\` to see what each one can do and \`integrations call\` to use it: Busabase holds the provider's token and makes the call, so you never need one. \`available\` lists ready-made ones not connected yet: to add one, call \`integrations connect\` and give the person its link. ${SCOPE_NOTE}`,
      successDescription: "Connected integrations, personal first.",
      spec: securedOperation,
    })
    .errors(errors)
    .output(ListAgentIntegrationsVOSchema),
  tools: oc
    .route({
      method: "GET",
      path: "/integrations/{slug}/tools",
      tags: ["Integrations"],
      summary: "List one integration's tools",
      description: `Asks the provider for its current tool list, with each tool's input JSON Schema. A provider can publish dozens of tools: pass \`detail: "summary"\` for names and one-line descriptions only, then \`tool\` to read the one you need in full (an unknown \`tool\` is a 404 naming the closest ones). ${SCOPE_NOTE}`,
      successDescription: "The integration and its tools.",
      spec: securedOperation,
    })
    .errors(callErrors)
    .input(ListIntegrationToolsInputSchema)
    .output(ListIntegrationToolsVOSchema),
  call: oc
    .route({
      method: "POST",
      path: "/integrations/{slug}/call",
      tags: ["Integrations"],
      summary: "Call one of an integration's tools",
      description: `Runs \`tool\` on the provider with \`arguments\` (matching the tool's input schema from \`integrations tools\`) and returns the provider's result unchanged. Needs a \`write\`-level or higher Agent key, because a tool can change things outside Busabase. A \`409\` means a person must reconnect it: call \`integrations connect\` with the same name and give them the link. ${SCOPE_NOTE}`,
      successDescription: "The provider's result.",
      spec: securedOperation,
    })
    .errors(callErrors)
    .input(CallIntegrationToolInputSchema)
    .output(CallIntegrationToolVOSchema),
  connect: oc
    .route({
      method: "POST",
      path: "/integrations/connect",
      tags: ["Integrations"],
      summary: "Get a link the person opens to connect (or reconnect) an integration",
      description:
        "Use when the person wants something from a tool that is not connected yet, or that needs reconnecting. Returns `connectUrl`: a Busabase page, valid for 30 minutes and only for the person behind this credential, where they sign in to the provider (OAuth), paste its token, or enter a mailbox's address and app password. Give them the link as it is and never ask for a password or token in the conversation. Once they say they are done, check `integrations list` (or poll it) and continue with `slug`. `status: connected` means it already works. `scope: space` shares it with the space in `x-busabase-space` and needs a space owner or admin. Needs a `write`-level or higher Agent key.",
      successDescription: "A connect link, or that it is already connected.",
      spec: securedOperation,
    })
    .errors({
      ...errors,
      BAD_REQUEST: { status: 400, message: "Bad Request", data: ErrorBodySchema },
    })
    .input(ConnectIntegrationInputSchema)
    .output(ConnectIntegrationLinkVOSchema),
};
