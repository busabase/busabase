import { randomUUID } from "node:crypto";
import { os as baseOs, enhanceRouter, implement, ORPCError } from "@orpc/server";
import { busabaseContract } from "busabase-contract/contract/busabase";
import { getContextActorId, getContextSpaceId } from "../../context";
import { assertWorkspacePermission } from "../../logic/node-acl";
import { listCatalog } from "./logic/agent-catalog";
import {
  deleteAgentHistory,
  disconnectAgentConnection,
  disconnectComputer,
} from "./logic/agent-connection";
import { getAgentConnectionDetail, renameAgentConnection } from "./logic/agent-connection-detail";
import { listAgentConnections } from "./logic/agent-connection-list";
import {
  agentSessionScopeReferences,
  describeAgentSessionStorageError,
  logAgentSessionDiagnostic,
} from "./logic/agent-session-diagnostics";
import {
  AgentSessionTerminalError,
  cancelAgentSession,
  closeAgentSession,
  createAgentSession,
  getAgentSessionObservation,
  getAgentSessionSnapshot,
  listAgentSessions,
  listAgentSessionsPaged,
  resolveAgentResource,
  respondToAgentInput,
  respondToAgentPermission,
  setAgentSessionConfigOption,
  startAgentSessionPrompt,
  subscribeAgentSession,
} from "./logic/agent-session-manager";
import { renameAgentSession } from "./logic/agent-session-title";
import { askAgent, getAgentAnswer, listAgents, stopAgent } from "./logic/ask-agent";
import { connectBudaAcp } from "./logic/buda-acp-connection";
import { getBudaConnectionIssue } from "./logic/buda-connection-issue";
import { addComputerAgent, listAgentComputers, renameAgentComputer } from "./logic/computer-agents";
import {
  cancelRouterEnrollment,
  listRouterGrants,
  mintRouterEnrollment,
  pollRouterEnrollmentStatus,
  registerRouterConnection,
} from "./logic/router-enrollment";

const os = implement(busabaseContract);

/** Domain guidance is safe to show; raw database exceptions never cross RPC. */
function fail(error: unknown): never {
  // Validated provider errors may carry private transport retry evidence;
  // that does not make them conversation-storage failures.
  if (getBudaConnectionIssue(error)) throw error;
  const storage = describeAgentSessionStorageError(error);
  let queryFailure = false;
  try {
    queryFailure = Boolean(
      error &&
        typeof error === "object" &&
        typeof Reflect.get(error, "query") === "string" &&
        Array.isArray(Reflect.get(error, "params")),
    );
  } catch {
    /* Unreadable third-party diagnostics are never rendered. */
  }
  if (storage.failureClass === "storage_failure" || storage.driverCode || queryFailure) {
    const diagnosticRef = `diag_${randomUUID().replaceAll("-", "")}`;
    logAgentSessionDiagnostic(
      "rpc_storage_failed",
      {
        ...agentSessionScopeReferences({
          spaceId: getContextSpaceId(),
          actorId: getContextActorId() ?? null,
        }),
        diagnosticRef,
        stage: "rpc",
        outcome: "storage_failure",
      },
      { level: "warn", error, force: true },
    );
    throw new ORPCError("SERVICE_UNAVAILABLE", {
      message: `Conversation history could not be confirmed. Check the session status before retrying. Reference: ${diagnosticRef}.`,
    });
  }
  if (error instanceof ORPCError) throw error;
  const message = error instanceof Error ? error.message : String(error);
  throw new ORPCError("BAD_REQUEST", { message });
}

/**
 * The one gate for the whole agents family.
 *
 * `write`, deliberately, and not the `manage` that
 * `access-control/api-key-level.ts` assigns this family. Those two answer
 * different questions and both are enforced, in different places:
 *
 * - **Credentials** (an API key on `/api/v1`, an embed capability): the ledger's
 *   `manage` already applies (`write` for the four published operations), via
 *   `resolveRequiredLevel` in `openapi/router.ts` and
 *   `embed-links/runtime-router.ts`. A leaked key below `write` still cannot
 *   start an agent. Nothing here relaxes that.
 * - **People in the dashboard** (`/api/rpc`, this path): never checked the
 *   ledger at all, for any family. `write` is the first floor this path has
 *   had, and it draws the line where a Cloud member's own laptop is: on Cloud
 *   the agent runs on the member's machine, through their own tunnel, under
 *   their own OS account and credentials, and anything it writes back is still
 *   capped to a proposal. A `read` member, an anonymous visitor, and a
 *   downgraded credential are all still refused.
 *
 * Going to `manage` here would have made agents the only family in the product
 * enforcing the ledger against humans — vault and webhooks sit at the same
 * declared tier and remain reachable by any member on this path — while
 * removing the feature from most Cloud users. Levelling all three up is a real
 * question, but it is a security decision about three features, not a side
 * effect of shipping this one.
 *
 * Applied as ONE middleware over the whole sub-router rather than a call at the
 * top of each handler, for the same reason `publicSurfaceGuard` is written that
 * way in `router.ts`: a procedure added later inherits the guard instead of
 * needing someone to remember it. The `@`-mention feature reuses this by adding
 * its procedures to this router, not by copying the check.
 *
 * Not applied to the demo router: `router-demo.ts` is a separate implementation
 * of the same contract, serving a visitor who has no actor and no workspace
 * role at all. Its agent is scripted and touches nothing, so gating it would
 * only mean refusing a fake.
 */
const requireAgentWorkspaceAccess = baseOs.middleware(({ next }) => {
  assertWorkspacePermission("write");
  return next();
});

const agentsRouterImpl = {
  list: os.agents.list.handler(() => listAgents()),

  ask: os.agents.ask.handler(async ({ input }) => {
    try {
      return await askAgent(input);
    } catch (error) {
      return fail(error);
    }
  }),

  getAnswer: os.agents.getAnswer.handler(async ({ input, signal }) => {
    try {
      return await getAgentAnswer(input, signal);
    } catch (error) {
      return fail(error);
    }
  }),

  stop: os.agents.stop.handler(async ({ input }) => {
    try {
      return await stopAgent(input.conversationId);
    } catch (error) {
      return fail(error);
    }
  }),

  routerEnrollment: {
    grants: os.agents.routerEnrollment.grants.handler(() => listRouterGrants()),
    mint: os.agents.routerEnrollment.mint.handler(({ input }) =>
      mintRouterEnrollment(input.grantId, input.agentSlug),
    ),
    status: os.agents.routerEnrollment.status.handler(({ input }) =>
      pollRouterEnrollmentStatus(input.grantId, input.enrollmentId),
    ),
    complete: os.agents.routerEnrollment.complete.handler(({ input }) =>
      registerRouterConnection(input.grantId, input.enrollmentId, input.agentSlug),
    ),
    cancel: os.agents.routerEnrollment.cancel.handler(({ input }) =>
      cancelRouterEnrollment(input.grantId, input.enrollmentId),
    ),
  },
  catalog: os.agents.catalog.handler(() => listCatalog()),

  connections: {
    connectBuda: os.agents.connections.connectBuda.handler(async ({ input }) => {
      try {
        return await connectBudaAcp(input);
      } catch (error) {
        return fail(error);
      }
    }),
    list: os.agents.connections.list.handler(({ input }) => listAgentConnections(input.scope)),
    detail: os.agents.connections.detail.handler(({ input }) =>
      getAgentConnectionDetail(input.slug),
    ),
    rename: os.agents.connections.rename.handler(({ input }) =>
      renameAgentConnection(input.slug, input.name),
    ),
  },

  computers: {
    list: os.agents.computers.list.handler(async () => {
      try {
        return await listAgentComputers();
      } catch (error) {
        return fail(error);
      }
    }),
    addAgent: os.agents.computers.addAgent.handler(async ({ input }) => {
      try {
        return await addComputerAgent(input.computerId, input.agentSlug);
      } catch (error) {
        return fail(error);
      }
    }),
    rename: os.agents.computers.rename.handler(async ({ input }) => {
      try {
        await renameAgentComputer(input.computerId, input.name);
        return { ok: true };
      } catch (error) {
        return fail(error);
      }
    }),
    disconnect: os.agents.computers.disconnect.handler(async ({ input }) => {
      try {
        await disconnectComputer(input.computerId);
        return { ok: true };
      } catch (error) {
        return fail(error);
      }
    }),
  },

  disconnect: os.agents.disconnect.handler(async ({ input }) => {
    try {
      return await disconnectAgentConnection(input.slug);
    } catch (error) {
      return fail(error);
    }
  }),

  deleteHistory: os.agents.deleteHistory.handler(async ({ input }) => {
    try {
      return await deleteAgentHistory(input.slug);
    } catch (error) {
      return fail(error);
    }
  }),

  sessions: {
    list: os.agents.sessions.list.handler(() => listAgentSessions()),

    observation: os.agents.sessions.observation.handler(async ({ input }) => {
      try {
        return await getAgentSessionObservation(input.sessionId);
      } catch (error) {
        return fail(error);
      }
    }),

    listPaged: os.agents.sessions.listPaged.handler(async ({ input }) => {
      try {
        return await listAgentSessionsPaged(input);
      } catch (error) {
        return fail(error);
      }
    }),

    create: os.agents.sessions.create.handler(async ({ input }) => {
      try {
        return await createAgentSession({
          slug: input.slug,
          spaceId: getContextSpaceId(),
          commandId: input.commandId,
        });
      } catch (error) {
        return fail(error);
      }
    }),

    prompt: os.agents.sessions.prompt.handler(async ({ input }) => {
      try {
        await startAgentSessionPrompt(
          input.sessionId,
          input.text,
          input.attachments,
          input.presentation,
          input.contextReferences,
          input.resourceContext,
          input.commandId,
        );
        return {
          accepted: true,
          sessionId: input.sessionId,
          ...(input.commandId ? { commandId: input.commandId } : {}),
        };
      } catch (error) {
        if (error instanceof AgentSessionTerminalError) {
          return {
            accepted: false,
            sessionId: input.sessionId,
            status: error.status,
            promptRecorded: error.promptRecorded,
            message: error.message,
          };
        }
        return fail(error);
      }
    }),

    cancel: os.agents.sessions.cancel.handler(async ({ input }) => {
      try {
        await cancelAgentSession(input.sessionId, input.commandId);
        return { ok: true };
      } catch (error) {
        return fail(error);
      }
    }),

    close: os.agents.sessions.close.handler(async ({ input }) => {
      try {
        await closeAgentSession(input.sessionId, input.commandId);
        return { ok: true };
      } catch (error) {
        return fail(error);
      }
    }),

    rename: os.agents.sessions.rename.handler(async ({ input }) => {
      try {
        return await renameAgentSession(input.sessionId, input.title);
      } catch (error) {
        return fail(error);
      }
    }),

    respondToPermission: os.agents.sessions.respondToPermission.handler(async ({ input }) => {
      try {
        await respondToAgentPermission(
          input.sessionId,
          input.requestId,
          input.optionId,
          input.commandId,
        );
        return { ok: true };
      } catch (error) {
        return fail(error);
      }
    }),

    respondToInput: os.agents.sessions.respondToInput.handler(async ({ input }) => {
      try {
        await respondToAgentInput(
          input.sessionId,
          input.requestId,
          input.response,
          input.commandId,
        );
        return { ok: true };
      } catch (error) {
        return fail(error);
      }
    }),

    resolveResource: os.agents.sessions.resolveResource.handler(async ({ input }) => {
      try {
        return await resolveAgentResource(input.sessionId, input.resource);
      } catch (error) {
        return fail(error);
      }
    }),

    snapshot: os.agents.sessions.snapshot.handler(async ({ input }) => {
      try {
        return await getAgentSessionSnapshot(input.sessionId);
      } catch (error) {
        return fail(error);
      }
    }),

    setConfigOption: os.agents.sessions.setConfigOption.handler(async ({ input }) => {
      try {
        return await setAgentSessionConfigOption(
          input.sessionId,
          input.configId,
          input.value,
          input.source,
          input.commandId,
        );
      } catch (error) {
        return fail(error);
      }
    }),

    subscribe: os.agents.sessions.subscribe.handler(async function* ({ input, signal }) {
      try {
        yield* subscribeAgentSession(input.sessionId, input.afterSeq, signal);
      } catch (error) {
        return fail(error);
      }
    }),
  },
};

/** Exported already-guarded, so there is no unguarded variant to mount by mistake. */
export const agentsRouter = enhanceRouter(agentsRouterImpl, {
  errorMap: {},
  middlewares: [requireAgentWorkspaceAccess],
  dedupeLeadingMiddlewares: false,
});
