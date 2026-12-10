import { eventIterator, oc } from "@orpc/contract";
import { z } from "zod";
import {
  AgentCatalogEntryVOSchema,
  AgentConnectionDetailVOSchema,
  AgentConnectionInputSchema,
  AgentConnectionIssueVOSchema,
  AgentConnectionVOSchema,
  AgentResourceVOSchema,
  AgentSessionCommandReceiptVOSchema,
  AgentSessionEventVOSchema,
  AgentSessionIdInputSchema,
  AgentSessionObservationVOSchema,
  AgentSessionSnapshotVOSchema,
  AgentSessionStatusSchema,
  AgentSessionsPageVOSchema,
  AgentSessionVOSchema,
  ConnectBudaAcpInputSchema,
  ConnectBudaAcpResultSchema,
  CreateAgentSessionInputSchema,
  DeleteAgentHistoryInputSchema,
  DisconnectAgentInputSchema,
  ListAgentConnectionsInputSchema,
  ListAgentSessionsPagedInputSchema,
  PromptAgentSessionInputSchema,
  RenameAgentConnectionInputSchema,
  ResolveAgentResourceInputSchema,
  RespondToAgentInputSchema,
  RespondToAgentPermissionInputSchema,
  RouterEnrollmentCompleteInputSchema,
  RouterEnrollmentConnectionVOSchema,
  RouterEnrollmentInputSchema,
  RouterEnrollmentMintInputSchema,
  RouterEnrollmentMintVOSchema,
  RouterEnrollmentStatusVOSchema,
  RouterGrantVOSchema,
  SetAgentSessionConfigOptionInputSchema,
} from "./types";

/**
 * Agents contract — Busabase acting as an ACP *client*, driving external agents.
 *
 * Every procedure here is RPC-only (no `.route(...)`): these drive processes and
 * long-lived sockets, which is not something to publish as a REST/MCP tool
 * surface. It also keeps `subscribe`'s Event Iterator out of OpenAPI generation,
 * matching how `live.subscribe` is declared.
 */
const agentProcedure = oc.errors({
  AGENT_CONNECTION_RECONNECT_REQUIRED: { status: 412, data: AgentConnectionIssueVOSchema },
  AGENT_CONNECTION_ACCESS_DENIED: { status: 403, data: AgentConnectionIssueVOSchema },
  AGENT_CONNECTION_UNAVAILABLE: { status: 503, data: AgentConnectionIssueVOSchema },
});

export const agentsContract = {
  routerEnrollment: {
    grants: agentProcedure.output(RouterGrantVOSchema.array()),
    mint: agentProcedure
      .input(RouterEnrollmentMintInputSchema)
      .output(RouterEnrollmentMintVOSchema),
    status: agentProcedure
      .input(RouterEnrollmentInputSchema)
      .output(RouterEnrollmentStatusVOSchema),
    complete: agentProcedure
      .input(RouterEnrollmentCompleteInputSchema)
      .output(RouterEnrollmentConnectionVOSchema),
    cancel: agentProcedure.input(RouterEnrollmentInputSchema).output(z.object({ ok: z.boolean() })),
  },
  /** Connectable backends. Availability is resolved per request, not cached in the client. */
  catalog: agentProcedure.output(AgentCatalogEntryVOSchema.array()),

  disconnect: agentProcedure.input(DisconnectAgentInputSchema).output(
    z.object({
      ok: z.boolean(),
      endedSessionCount: z.number().int().nonnegative(),
    }),
  ),

  deleteHistory: agentProcedure.input(DeleteAgentHistoryInputSchema).output(
    z.object({
      ok: z.boolean(),
      deletedSessionCount: z.number().int().nonnegative(),
    }),
  ),

  connections: {
    /** Verify and save a Buda API-token connection; credentials are never returned. */
    connectBuda: agentProcedure.input(ConnectBudaAcpInputSchema).output(ConnectBudaAcpResultSchema),
    /** Connected backends in the current user's personal or active-space scope. */
    list: agentProcedure
      .input(ListAgentConnectionsInputSchema)
      .output(AgentConnectionVOSchema.array()),
    detail: agentProcedure.input(AgentConnectionInputSchema).output(AgentConnectionDetailVOSchema),
    rename: agentProcedure
      .input(RenameAgentConnectionInputSchema)
      .output(AgentConnectionDetailVOSchema),
  },

  sessions: {
    list: agentProcedure.output(AgentSessionVOSchema.array()),

    listPaged: agentProcedure
      .input(ListAgentSessionsPagedInputSchema)
      .output(AgentSessionsPageVOSchema),

    /** Confirm stream termination without loading transcript or command history. */
    observation: agentProcedure
      .input(AgentSessionIdInputSchema)
      .output(AgentSessionObservationVOSchema),

    create: agentProcedure.input(CreateAgentSessionInputSchema).output(AgentSessionVOSchema),

    /**
     * Accept a message for asynchronous execution. `accepted: true` means the
     * prompt is durable and the turn slot is owned; progress and completion
     * arrive through `subscribe`, so this RPC never spans the whole agent run.
     * A terminal session returns `accepted: false` instead of relying on error
     * text; `promptRecorded` tells the caller whether automatic continuation
     * can resend without duplicating a server echo.
     */
    prompt: agentProcedure.input(PromptAgentSessionInputSchema).output(
      z.discriminatedUnion("accepted", [
        z.object({
          accepted: z.literal(true),
          sessionId: z.string(),
          receipt: AgentSessionCommandReceiptVOSchema.optional(),
        }),
        z.object({
          accepted: z.literal(false),
          sessionId: z.string(),
          status: AgentSessionStatusSchema.extract(["ended", "failed"]),
          promptRecorded: z.boolean(),
          message: z.string(),
        }),
      ]),
    ),

    cancel: agentProcedure.input(AgentSessionIdInputSchema).output(z.object({ ok: z.boolean() })),

    close: agentProcedure.input(AgentSessionIdInputSchema).output(z.object({ ok: z.boolean() })),

    /**
     * Answer a pending `session/request_permission`. There is no auto-approve
     * and no "remember this choice" in this pass (deliberate, see spec) — every
     * request blocks the turn until a human calls this.
     */
    respondToPermission: agentProcedure
      .input(RespondToAgentPermissionInputSchema)
      .output(z.object({ ok: z.boolean() })),

    respondToInput: agentProcedure
      .input(RespondToAgentInputSchema)
      .output(z.object({ ok: z.boolean() })),

    resolveResource: agentProcedure
      .input(ResolveAgentResourceInputSchema)
      .output(AgentResourceVOSchema),

    snapshot: agentProcedure.input(AgentSessionIdInputSchema).output(AgentSessionSnapshotVOSchema),

    /**
     * Change the session's advertised model via ACP `session/set_config_option`.
     * `value` is validated against the session's currently advertised options
     * server-side — this is not a passthrough to the agent.
     */
    setConfigOption: agentProcedure
      .input(SetAgentSessionConfigOptionInputSchema)
      .output(AgentSessionVOSchema),

    /**
     * Live event stream for one session. Replays buffered events from `afterSeq`
     * first so a client that reconnects mid-turn does not lose the tokens it
     * missed, then follows live.
     */
    subscribe: agentProcedure
      .input(z.object({ sessionId: z.string().min(1), afterSeq: z.number().int().default(-1) }))
      .output(eventIterator(AgentSessionEventVOSchema)),
  },
};
