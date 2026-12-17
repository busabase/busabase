import { z } from "zod";

export const PREVIEWFILE_API_KEY = "PREVIEWFILE_API_KEY";

export const VaultItemKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Z_][A-Z0-9_]*$/, "Use uppercase letters, numbers, and underscores");

const VaultItemValueSchema = z.string().max(8192);

export const VaultItemKindSchema = z.enum(["secret", "variable"]);
export type VaultItemKind = z.infer<typeof VaultItemKindSchema>;

export const VaultScopeTypeSchema = z.enum([
  "personal",
  "workspace",
  "base",
  "agent",
  "tool",
  "api_key",
]);
export type VaultScopeType = z.infer<typeof VaultScopeTypeSchema>;

export const VaultEnvironmentSchema = z.enum(["local", "development", "staging", "production"]);
export type VaultEnvironment = z.infer<typeof VaultEnvironmentSchema>;

export const VaultAccessPolicySchema = z.object({
  runtime: z.boolean().default(true),
  reveal: z.boolean().default(true),
  edit: z.boolean().default(true),
  share: z.boolean().default(false),
});
export type VaultAccessPolicy = z.infer<typeof VaultAccessPolicySchema>;

export const VaultItemInputSchema = z.object({
  id: z.string().optional(),
  kind: VaultItemKindSchema,
  key: VaultItemKeySchema,
  value: VaultItemValueSchema,
  scopeType: VaultScopeTypeSchema.default("personal"),
  scopeId: z.string().trim().nullable().optional(),
  environment: VaultEnvironmentSchema.default("local"),
  description: z.string().trim().max(512).default(""),
  access: VaultAccessPolicySchema.default({
    runtime: true,
    reveal: true,
    edit: true,
    share: false,
  }),
});
export type VaultItemInput = z.infer<typeof VaultItemInputSchema>;

export const UpdateVaultSettingsInputSchema = z.object({
  items: z.array(VaultItemInputSchema).max(200),
  /** Cloud: explicit acknowledgement of the current Site deletion impact. */
  confirmationToken: z.string().max(4096).optional(),
});
export type UpdateVaultSettingsDTO = z.infer<typeof UpdateVaultSettingsInputSchema>;

export const UpdatePreviewFileCredentialInputSchema = z.object({
  apiKey: VaultItemValueSchema.trim().min(1).nullable(),
});
export type UpdatePreviewFileCredentialDTO = z.infer<typeof UpdatePreviewFileCredentialInputSchema>;

export const VaultItemVOSchema = VaultItemInputSchema.extend({
  id: z.string(),
  scopeId: z.string().nullable(),
  updatedAt: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type VaultItemVO = z.infer<typeof VaultItemVOSchema>;

export const VaultSettingsVOSchema = z.object({
  ownerId: z.string().nullable(),
  items: z.array(VaultItemVOSchema),
  updatedAt: z.string().nullable(),
});
export type VaultSettingsVO = z.infer<typeof VaultSettingsVOSchema>;

export const VaultRuntimeEnvSchema = z.record(VaultItemKeySchema, VaultItemValueSchema).default({});
export type VaultRuntimeEnv = z.infer<typeof VaultRuntimeEnvSchema>;

/** Most names one named runtime read may request. */
export const VAULT_NAMED_RUNTIME_MAX_NAMES = 20;

export const VaultNamedRuntimeInputSchema = z.object({
  names: z.array(VaultItemKeySchema).min(1).max(VAULT_NAMED_RUNTIME_MAX_NAMES),
});
export type VaultNamedRuntimeDTO = z.infer<typeof VaultNamedRuntimeInputSchema>;

export const VaultNamedRuntimeSourceSchema = z.enum(["personal", "workspace", "api_key"]);
export type VaultNamedRuntimeSource = z.infer<typeof VaultNamedRuntimeSourceSchema>;

export const VaultNamedRuntimeResultSchema = z.object({
  values: z.record(VaultItemKeySchema, VaultItemValueSchema),
  sources: z.record(VaultItemKeySchema, VaultNamedRuntimeSourceSchema),
  /** `secret` or `variable` per name: a client conceals secrets and may show variables. */
  kinds: z.record(VaultItemKeySchema, VaultItemKindSchema),
});
export type VaultNamedRuntimeVO = z.infer<typeof VaultNamedRuntimeResultSchema>;

export const VaultSuccessSchema = z.object({ success: z.boolean() });
