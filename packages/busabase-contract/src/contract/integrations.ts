import { oc } from "@orpc/contract";
import { z } from "zod";

/**
 * Integrations — external tools (Notion, Linear, Sentry, any remote MCP server)
 * a person or a space connected once in Busabase, which any agent holding a
 * Busabase credential can then use. Busabase keeps the provider's token and
 * makes the call; the agent never sees it. Cloud only (see the Integrations
 * spec in the Busabase Cloud app).
 *
 * Pure zod, no logic / db imports — the Cloud server mounts these exact
 * definitions (`oc.prefix("/api/v1")`), and the CLI and the MCP catalog are
 * built from them.
 */

export const IntegrationScopeSchema = z.enum(["personal", "space"]);
export type IntegrationScope = z.infer<typeof IntegrationScopeSchema>;

export const IntegrationAuthTypeSchema = z.enum(["oauth", "headers", "none"]);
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
  /** `oauth`: the person approves access at the provider. `headers`: the person pastes a token into Busabase. */
  signIn: z.enum(["oauth", "headers"]),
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
  description: z.string().nullable(),
  /** The tool's JSON Schema for `arguments`, as the provider published it. */
  inputSchema: z.record(z.string(), z.unknown()),
  readOnly: z.boolean().nullable(),
});
export type IntegrationToolVO = z.infer<typeof IntegrationToolVOSchema>;

export const ListIntegrationToolsInputSchema = z.object({
  slug: IntegrationSlugSchema,
  scope: IntegrationScopeSchema.optional(),
});
export type ListIntegrationToolsInput = z.infer<typeof ListIntegrationToolsInputSchema>;

export const ListIntegrationToolsVOSchema = z.object({
  integration: AgentIntegrationVOSchema,
  tools: z.array(IntegrationToolVOSchema),
});
export type ListIntegrationToolsVO = z.infer<typeof ListIntegrationToolsVOSchema>;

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
      description: `Tools (Notion, Linear, Sentry, any remote MCP server) the person or the space connected in Busabase. Use \`integrations tools\` to see what each one can do and \`integrations call\` to use it: Busabase holds the provider's token and makes the call, so you never need one. \`available\` lists ready-made ones not connected yet: to add one, call \`integrations connect\` and give the person its link. ${SCOPE_NOTE}`,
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
      description: `Asks the provider for its current tool list, with each tool's input JSON Schema. ${SCOPE_NOTE}`,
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
      description: `Runs \`tool\` on the provider with \`arguments\` (matching the tool's input schema from \`integrations tools\`) and returns the provider's result unchanged. Needs a \`write\`-level or higher API key, because a tool can change things outside Busabase. A \`409\` means a person must reconnect it: call \`integrations connect\` with the same name and give them the link. ${SCOPE_NOTE}`,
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
        "Use when the person wants something from a tool that is not connected yet, or that needs reconnecting. Returns `connectUrl`: a Busabase page, valid for 30 minutes and only for the person behind this credential, where they sign in to the provider (OAuth) or paste its token. Give them the link as it is and never ask for a password or token in the conversation. Once they say they are done, check `integrations list` (or poll it) and continue with `slug`. `status: connected` means it already works. `scope: space` shares it with the space in `x-busabase-space` and needs a space owner or admin. Needs a `write`-level or higher API key.",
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
