import { z } from "zod";

/** Safe recovery guidance; never provider messages, credentials, or storage payloads. */
export const AgentConnectionIssueVOSchema = z.object({
  provider: z.literal("buda"),
  reason: z.enum([
    "credential_unreadable",
    "credential_invalid",
    "credential_rejected",
    "access_denied",
    "upstream_unavailable",
    "invalid_response",
    "connection_changed",
  ]),
  stage: z.enum([
    "vault_decode",
    "payload_validation",
    "oauth_refresh",
    "websocket_upgrade",
    "initialize",
  ]),
  diagnosticRef: z.string().regex(/^bdiag_[a-f0-9]{32}$/),
  retryable: z.boolean(),
  reconnectRequired: z.boolean(),
});
export type AgentConnectionIssueVO = z.infer<typeof AgentConnectionIssueVOSchema>;
