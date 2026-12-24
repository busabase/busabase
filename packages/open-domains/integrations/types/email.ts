import { z } from "zod";

/**
 * A mailbox connected with its address and an app password (授权码) over
 * IMAP (read, search, drafts, folders, flags) and SMTP (send). Unlike the
 * remote MCP integrations, the tools run inside the host app: the host stores
 * an `EmailAccount` encrypted and calls `callEmailTool` from
 * `logic/email-tools.ts` with it. Pure types, safe for client bundles.
 */

/** `tls`: TLS from the first byte (IMAP 993, SMTP 465). `starttls`: plain connect upgraded before login (IMAP 143, SMTP 587). Plaintext login is never allowed. */
export const EmailServerSecuritySchema = z.enum(["tls", "starttls"]);
export type EmailServerSecurity = z.infer<typeof EmailServerSecuritySchema>;

export const EmailServerSchema = z.object({
  host: z
    .string()
    .trim()
    .min(1)
    .max(253)
    .regex(/^[A-Za-z0-9.-]+$/, "Use a host name such as imap.example.com"),
  port: z.number().int().min(1).max(65535),
  security: EmailServerSecuritySchema,
});
export type EmailServer = z.infer<typeof EmailServerSchema>;

/** Everything needed to log in. Stored only encrypted; never sent to a client or an agent. */
export const EmailAccountSchema = z.object({
  /** The catalog entry (`data/email-providers.ts`) it was connected with. */
  providerKey: z.string().min(1),
  address: z.string().trim().email().max(254),
  /** The login name when it is not the address itself. */
  username: z.string().trim().min(1).max(254).optional(),
  /** The app password / 授权码 (or the account password where the provider allows it). */
  password: z.string().min(1).max(512),
  /** Shown as the sender name on mail sent from the integration. */
  displayName: z.string().trim().max(120).optional(),
  imap: EmailServerSchema,
  smtp: EmailServerSchema,
});
export type EmailAccount = z.infer<typeof EmailAccountSchema>;

/**
 * What the connect form sends. Catalog providers fill `imap`/`smtp` from the
 * catalog; only `custom-email` requires them.
 */
export const EmailConnectInputSchema = z.object({
  address: z.string().trim().email().max(254),
  password: z.string().min(1).max(512),
  username: z.string().trim().min(1).max(254).optional(),
  displayName: z.string().trim().max(120).optional(),
  imap: EmailServerSchema.optional(),
  smtp: EmailServerSchema.optional(),
});
export type EmailConnectInput = z.infer<typeof EmailConnectInputSchema>;

/** One mailbox provider in the catalog. */
export interface EmailProvider {
  providerKey: string;
  displayName: string;
  /** One line for pickers. */
  description: string;
  /** Mail domains that identify it, used to suggest the provider from a typed address. */
  domains: readonly string[];
  /** Fixed servers; absent for `custom-email`, where the person types them. */
  imap?: EmailServer;
  smtp?: EmailServer;
  /** What the password field asks for, e.g. "授权码". */
  passwordLabel: string;
  /** Where in the provider's settings the app password is turned on, in plain words. */
  passwordHint: string;
  /** Official help page for that setting, when one was checked. */
  helpUrl?: string;
}

/** The status of a host's email connection after a failure, by cause. */
export const EmailIntegrationErrorCodeSchema = z.enum([
  /** The server refused the address/password: the person must enter a new 授权码. */
  "auth_failed",
  /** Could not reach or talk to the server (DNS, TCP, TLS, timeout). Retry later. */
  "connection_failed",
  /** The host or port is not allowed (private network, unusual port). */
  "blocked_host",
]);
export type EmailIntegrationErrorCode = z.infer<typeof EmailIntegrationErrorCodeSchema>;

/** A tool as listed to an agent; `inputSchema` is JSON Schema. */
export interface EmailToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** Same shape as an MCP `CallToolResult`, so hosts treat both alike. */
export interface EmailToolCallResult {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}
