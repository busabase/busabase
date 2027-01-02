/**
 * The consumer-facing half of task #14's proxy (spec §5.3 point 1 / §5.4):
 * the Router plays ACP AGENT toward an external consumer (Zed, Busabase, a
 * script) exactly the way Buda's own ACP agent implementation plays it
 * toward ITS consumers — same SDK shape (`acp.agent()` + `AcpServer`),
 * copied per spec §5.3's own citation
 * rather than re-derived. The one real difference from Buda's file, and the
 * whole point of this task: Buda's handlers translate ACP calls into ITS OWN
 * backend (`chat-service.ts`) because Buda has no other agent runtime to
 * defer to. This Router already has one — `sessions-logic.ts`'s
 * `startAgentSession`/`promptAgentSession`/`endAgentSession`, already
 * agent-kind-agnostic across `bridged` and `remote-acp` (task #13) — so every
 * handler below is a thin translation onto THOSE, never a second
 * connection-resolution or relay implementation.
 *
 * ## The relay generalization, and why it needed almost none
 *
 * The task brief expected a change inside `session-relay-registry.ts` to let
 * a live ACP connection "attach as a watcher" alongside the dashboard's
 * pull-based `EventQueue`. Investigating that file found a smaller fix:
 * `promptAgentSession`'s `AsyncGenerator<AgentSessionStreamEventVO>` is
 * ALREADY consumer-agnostic — the dashboard's oRPC `sessions.prompt`
 * procedure is just one `for await` reader of it (`router.ts`). This file is
 * the SECOND reader, translating the same wire-shaped events into real
 * outbound ACP calls on `ctx.client` instead of an SSE chunk. No new sink
 * type, no dual-queue abstraction — `watchSession`/`stopWatchingSession`
 * inside `promptAgentSession` are exercised completely unmodified.
 *
 * The one genuine gap: `permission_request` events are, for the dashboard,
 * purely informational (display a card; the ANSWER arrives later via a
 * separate `sessions.answerPermission` oRPC call hitting
 * `answerSessionPermission`). An external consumer instead answers a
 * forwarded `session/request_permission` INLINE, as the response to its own
 * real ACP request — and that response can legitimately be `{outcome:
 * "cancelled"}`, which `answerSessionPermission` had no way to express (it
 * only ever resolved `"selected"`). That is the one real generalization this
 * task made: `session-relay-registry.ts#resolveSessionPermission` widens the
 * resolution function to accept a full `acp.RequestPermissionOutcome`,
 * with `answerSessionPermission` kept as a `"selected"`-only wrapper for the
 * dashboard's existing call site. Same timer, same `pendingPermission` map,
 * same "never falls back to auto-allow" contract — untouched.
 */

import {
  type AgentSessionStreamEventVO,
  agentTurnFailureData,
  BeginChannelFilesInputSchema,
  CHANNEL_FILE_METHODS,
  ChannelFilesPromptBindingSchema,
  ChannelFilesScopeSchema,
  ReadChannelFileInputSchema,
  readFirstDownloadWaitMeta,
  readHostAccessMeta,
  readHostWorkdirMeta,
  WriteChannelFileInputSchema,
} from "@acprouter/contract";
import * as acp from "@agentclientprotocol/sdk";
import { ORPCError } from "@orpc/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { runWithMemberContext } from "../../../context";
import type { Database } from "../../../db";
import { acprouterAgentSessions } from "../schema/agent-sessions";
import { acprouterAgents } from "../schema/agents";
import { acprouterConsumerApiKeys } from "../schema/consumer-api-keys";
import {
  resolveAcpDiagnosticConnectionId,
  runWithAcpDiagnosticConnection,
} from "./acp-diagnostic-context";
import { isRequestError } from "./acp-request-error";
import { type ChannelFileMethod, relayChannelFileRequest } from "./channel-files-logic";
import { resolveConsumerApiKeyId } from "./consumer-api-keys-logic";
import { getSessionCapabilities } from "./session-capabilities-registry";
import { getSessionChannelFiles } from "./session-channel-files-registry";
import { registerSessionElicitationHandler } from "./session-elicitation-relay";
import {
  getSessionHistoryManifest,
  listSessionEventPage,
  readSessionHistoryPage,
} from "./session-events-logic";
import {
  flushSessionEvents,
  isDiagnosticAgentMessageChunk,
  resolveSessionPermission,
} from "./session-relay-registry";
import {
  cancelAgentTurn,
  loadAgentSession,
  promptAgentSession,
  setAgentSessionConfiguration,
  startAgentSession,
} from "./sessions-logic";

export interface ConsumerAcpIdentity {
  agentId: string;
  keyId: string;
  ownerId: string;
}

/**
 * Resolves the identity for an inbound consumer ACP WebSocket upgrade —
 * mirrors Buda's own ACP auth resolution shape (bearer token +
 * `?agentId=`), but the credential itself is this Router's own minted
 * consumer API key (task #14), not a Buda `sk_...` personal key: OSS ships
 * with no accounts (spec §8.1), so there is no user identity to resolve here
 * at all — only "does this bearer value name a real, non-revoked key for
 * exactly this agent."
 *
 * Deliberately async and NOT awaited by the route (`route.ts` kicks this off
 * unawaited, same as Buda's `resolveAcpAuth` and `machine-bridge-connection
 * .ts`'s `dbPromise` pattern) — see this module's own doc comment and the
 * route file for the full same-tick reasoning this reprises rather than
 * re-derives.
 */
export async function resolveConsumerAcpAuth(
  dbPromise: Promise<Database>,
  request: Request,
): Promise<ConsumerAcpIdentity | null> {
  const authHeader = request.headers.get("authorization");
  const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  const agentId = new URL(request.url).searchParams.get("agentId")?.trim();
  if (!agentId) return null;

  const db = await dbPromise;
  const keyId = await resolveConsumerApiKeyId(db, agentId, bearerToken);
  if (!keyId) return null;

  // The verified key authorizes this exact agent. Resolve its stored tenant,
  // never a query-string owner or the dashboard's ambient session actor.
  const [agent] = await db
    .select({ ownerId: acprouterAgents.ownerId })
    .from(acprouterAgents)
    .where(eq(acprouterAgents.id, agentId))
    .limit(1);
  return agent ? { agentId, keyId, ownerId: agent.ownerId } : null;
}

/**
 * Forwards one `permission_request` event to the consumer's own ACP client
 * as a real `session/request_permission` REQUEST, then resolves the SAME
 * pending permission (blocking whichever underlying `bridged`/`remote-acp`
 * connection is waiting on it) with whatever real outcome the consumer gave.
 * Deliberately fire-and-forget from the caller's point of view (never
 * awaited inside the `for await` loop below) — the underlying agent is
 * already blocked on this same promise, so nothing else will produce another
 * event for this session until it resolves one way or another, and NOT
 * awaiting here means the loop stays free to observe `session_ended` if the
 * shared timeout fires first (`resolveSessionPermission` no-ops on a
 * already-resolved/timed-out permission — see its own doc comment).
 *
 * A consumer connection that errors or drops mid-request resolves
 * `cancelled` rather than leaving the underlying agent's tool call hanging
 * until the 5-minute timeout — same "never silently hang" posture as every
 * other error path in this domain, just triggered sooner than the shared
 * backstop.
 */
function relayPermissionRequestToConsumer(
  dbPromise: Promise<Database>,
  client: acp.AgentContext,
  sessionId: string,
  event: Extract<AgentSessionStreamEventVO, { type: "permission_request" }>,
): void {
  void client
    .request(acp.methods.client.session.requestPermission, {
      sessionId,
      toolCall: event.toolCall,
      options: event.options,
    })
    .then((response) => {
      resolveSessionPermission(dbPromise, sessionId, response.outcome);
    })
    .catch(() => {
      resolveSessionPermission(dbPromise, sessionId, { outcome: "cancelled" });
    });
}

/**
 * Builds the ACP `AgentApp` for one consumer WebSocket connection. Called
 * once per connection from `apps/acprouter/src/app/api/acp/route.ts`'s
 * `UPGRADE` handler, with `identityPromise` still unresolved — see that
 * file and `resolveConsumerAcpAuth`'s doc comment for why: the SDK must
 * already be listening before any DB lookup is awaited, or the consumer's
 * first `initialize` message can be silently dropped (the exact bug class
 * this Router's own `/api/acp` route documents hitting and fixing). Every
 * handler below awaits `identityPromise` first — by the time any of them
 * run, `AcpServer...accept()` has already wired the stream.
 */
export function createConsumerAcpAgentApp(
  dbPromise: Promise<Database>,
  identityPromise: Promise<ConsumerAcpIdentity | null>,
  diagnosticRequest?: Request,
  authorizeCurrentConsumer?: (identity: ConsumerAcpIdentity) => Promise<boolean>,
  options: { answerWithinMs?: number } = {},
): acp.AgentApp {
  const diagnosticConnectionId = resolveAcpDiagnosticConnectionId(diagnosticRequest);
  let elicitationCapabilities: acp.ClientCapabilities["elicitation"];
  let resumeWithoutReplay = false;
  let historyPages = false;
  async function requireIdentity(): Promise<ConsumerAcpIdentity> {
    const identity = await identityPromise;
    if (!identity) {
      throw new Error(
        "Unauthorized: connect with `Authorization: Bearer <consumer API key>` and " +
          "`?agentId=<id>` naming the agent that key was minted for (Agents page → " +
          "Copy connection info).",
      );
    }
    const db = await dbPromise;
    const [active] = await db
      .select({ id: acprouterConsumerApiKeys.id })
      .from(acprouterConsumerApiKeys)
      .innerJoin(acprouterAgents, eq(acprouterAgents.id, acprouterConsumerApiKeys.agentId))
      .where(
        and(
          eq(acprouterConsumerApiKeys.id, identity.keyId),
          eq(acprouterConsumerApiKeys.agentId, identity.agentId),
          eq(acprouterAgents.ownerId, identity.ownerId),
          isNull(acprouterConsumerApiKeys.revokedAt),
          isNull(acprouterAgents.deletedAt),
        ),
      )
      .limit(1);
    if (!active) throw new Error("Consumer authorization is no longer active.");
    // Hosted grant/membership authority belongs to the host. Check it at
    // control boundaries; streaming continues under the host's renewable lease.
    if (authorizeCurrentConsumer && !(await authorizeCurrentConsumer(identity)))
      throw new Error("Consumer enrollment authority is no longer active.");
    return identity;
  }

  async function withIdentity<T>(
    fn: (db: Database, identity: ConsumerAcpIdentity) => Promise<T>,
  ): Promise<T> {
    const identity = await requireIdentity();
    const db = await dbPromise;
    try {
      return await runWithAcpDiagnosticConnection(diagnosticConnectionId, () =>
        runWithMemberContext({ db, ownerId: identity.ownerId }, () => fn(db, identity)),
      );
    } catch (error) {
      // The ACP SDK masks ordinary errors as "Internal error". Our logic's
      // explicit public failures need actionable messages on this transport too.
      if (error instanceof ORPCError) throw new acp.RequestError(-32000, error.message, error.data);
      // A host such as Next.js can load the ACP SDK once per route. The bridge's
      // error then comes from another copy, and this side's SDK would mask its
      // code and reason as "Internal error" too.
      if (!(error instanceof acp.RequestError) && isRequestError(error))
        throw new acp.RequestError(error.code, error.message, error.data);
      throw error;
    }
  }

  async function requireSession(
    db: Database,
    identity: ConsumerAcpIdentity,
    sessionId: string,
  ): Promise<void> {
    const [session] = await db
      .select({
        agentId: acprouterAgentSessions.agentId,
        consumerId: acprouterAgentSessions.consumerId,
      })
      .from(acprouterAgentSessions)
      .where(eq(acprouterAgentSessions.id, sessionId))
      .limit(1);
    // Legacy unbound rows are not automatically claimed by a consumer that
    // happens to know their ID. Dashboard-owned sessions remain dashboard-only.
    if (session?.agentId !== identity.agentId || session.consumerId !== identity.keyId) {
      throw new ORPCError("NOT_FOUND", { message: "Session is unavailable for this agent." });
    }
  }

  const filesRequest = (method: ChannelFileMethod, params: { sessionId: string }) =>
    withIdentity(async (db, identity) => {
      await requireSession(db, identity, params.sessionId);
      const result = await relayChannelFileRequest(db, identity.agentId, method, params);
      await requireIdentity();
      await requireSession(db, identity, params.sessionId);
      return result;
    });

  return acp
    .agent({ name: "acprouter" })
    .onRequest(acp.methods.agent.initialize, async (ctx) => {
      await requireIdentity();
      elicitationCapabilities = ctx.params.clientCapabilities?.elicitation;
      const requested = ctx.params.clientCapabilities?._meta?.acprouter as
        | { resumeWithoutReplay?: unknown; historyPage?: unknown }
        | undefined;
      resumeWithoutReplay = requested?.resumeWithoutReplay === 1;
      historyPages = requested?.historyPage === 1;
      // This declares relay transport support, not a native model guarantee.
      // A bridged agent is spawned only at session/new, so new/load also carry
      // its actual capabilities. Image dispatch requires that session's image:true.
      return {
        protocolVersion: acp.PROTOCOL_VERSION,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, audio: false, embeddedContext: false },
          ...(resumeWithoutReplay || historyPages
            ? {
                _meta: {
                  acprouter: {
                    ...(resumeWithoutReplay ? { resumeWithoutReplay: 1 } : {}),
                    ...(historyPages
                      ? {
                          historyPage: 1,
                          cursorVersion: 1,
                          sourceCoverage: "unknown",
                          topology: "single-active-relay",
                        }
                      : {}),
                  },
                },
              }
            : {}),
        },
      };
    })
    .onRequest(acp.methods.agent.session.new, (ctx) =>
      withIdentity(async (db, identity) => {
        const response = await startAgentSession(db, identity.agentId, {
          consumerId: identity.keyId,
          hostWorkdir: readHostWorkdirMeta(ctx.params._meta),
          hostAccess: readHostAccessMeta(ctx.params._meta),
          firstDownloadWaitMs: readFirstDownloadWaitMeta(ctx.params._meta),
        });
        return {
          sessionId: response.sessionId,
          configOptions: response.configOptions,
          modes: response.modes,
          _meta: {
            promptCapabilities: getSessionCapabilities(response.sessionId) ?? {},
            ...(getSessionChannelFiles(response.sessionId)
              ? { channelFiles: getSessionChannelFiles(response.sessionId) }
              : {}),
          },
        };
      }),
    )
    .onRequest(acp.methods.agent.session.load, (ctx) =>
      withIdentity(async (db, identity) => {
        await requireSession(db, identity, ctx.params.sessionId);
        const requested = ctx.params._meta?.acprouter as { replayHistory?: unknown } | undefined;
        const skipReplay =
          historyPages || (resumeWithoutReplay && requested?.replayHistory === false);
        const response = await loadAgentSession(
          db,
          {
            agentId: identity.agentId,
            sessionId: ctx.params.sessionId,
            hostWorkdir: readHostWorkdirMeta(ctx.params._meta),
            hostAccess: readHostAccessMeta(ctx.params._meta),
            firstDownloadWaitMs: readFirstDownloadWaitMeta(ctx.params._meta),
          },
          async () => {
            if (skipReplay) return;
            await flushSessionEvents(ctx.params.sessionId);
            const manifest = await getSessionHistoryManifest(db, ctx.params.sessionId);
            if (manifest.retainedFromSeq > 1)
              throw new ORPCError("PRECONDITION_FAILED", {
                message:
                  "HISTORY_GAP: negotiate historyPage to inspect the retained recovery cache.",
              });
            const startedAt = Date.now();
            let replayed = 0;
            let totalBytes = 0;
            let afterSeq = 0;
            while (true) {
              await requireIdentity();
              await requireSession(db, identity, ctx.params.sessionId);
              const page = await listSessionEventPage(
                db,
                ctx.params.sessionId,
                afterSeq,
                256,
                manifest.throughSeq,
              );
              replayed += page.events.length;
              totalBytes += Buffer.byteLength(JSON.stringify(page.events));
              if (replayed > 5000 || totalBytes > 4 * 1024 * 1024 || Date.now() - startedAt > 10000)
                throw new ORPCError("PRECONDITION_FAILED", {
                  message:
                    "HISTORY_CAPACITY: legacy replay exceeded its bounded budget. Negotiate historyPage.",
                });
              // A page query can outlive a revoke. Recheck before publishing
              // its result; stream leases do not authorize another history page.
              await requireIdentity();
              await requireSession(db, identity, ctx.params.sessionId);
              for (const event of page.events) {
                if (event.type !== "session_update") continue;
                if (isDiagnosticAgentMessageChunk(event.update)) continue;
                await ctx.client.notify(acp.methods.client.session.update, {
                  sessionId: ctx.params.sessionId,
                  update: event.update,
                });
              }
              if (page.nextAfterSeq === null) break;
              afterSeq = page.nextAfterSeq;
            }
          },
        );
        return {
          configOptions: response.configOptions,
          modes: response.modes,
          _meta: {
            promptCapabilities: getSessionCapabilities(ctx.params.sessionId) ?? {},
            ...(getSessionChannelFiles(ctx.params.sessionId)
              ? { channelFiles: getSessionChannelFiles(ctx.params.sessionId) }
              : {}),
            ...(skipReplay
              ? {
                  acprouter: {
                    replayHistory: false,
                    ...(historyPages
                      ? { history: await getSessionHistoryManifest(db, ctx.params.sessionId) }
                      : {}),
                  },
                }
              : {}),
          },
        };
      }),
    )
    .onRequest(
      "_acprouter/history/page",
      z.object({
        sessionId: z.string(),
        cursor: z.string().max(4096).optional(),
        limit: z.number().int().min(1).max(256).optional(),
      }),
      (ctx) =>
        withIdentity(async (db, identity) => {
          if (!historyPages) throw acp.RequestError.methodNotFound("_acprouter/history/page");
          const params = ctx.params as { sessionId?: unknown; cursor?: unknown; limit?: unknown };
          if (
            typeof params.sessionId !== "string" ||
            (params.cursor !== undefined && typeof params.cursor !== "string") ||
            (params.limit !== undefined && typeof params.limit !== "number")
          )
            throw acp.RequestError.invalidParams();
          await requireSession(db, identity, params.sessionId);
          const result = await readSessionHistoryPage(db, {
            sessionId: params.sessionId,
            cursor: params.cursor as string | undefined,
            limit: params.limit as number | undefined,
          });
          await requireIdentity();
          await requireSession(db, identity, params.sessionId);
          return result;
        }),
    )
    .onRequest(CHANNEL_FILE_METHODS.begin, BeginChannelFilesInputSchema, (ctx) =>
      filesRequest(CHANNEL_FILE_METHODS.begin, ctx.params),
    )
    .onRequest(CHANNEL_FILE_METHODS.write, WriteChannelFileInputSchema, (ctx) =>
      filesRequest(CHANNEL_FILE_METHODS.write, ctx.params),
    )
    .onRequest(CHANNEL_FILE_METHODS.commit, ChannelFilesScopeSchema, (ctx) =>
      filesRequest(CHANNEL_FILE_METHODS.commit, ctx.params),
    )
    .onRequest(CHANNEL_FILE_METHODS.read, ReadChannelFileInputSchema, (ctx) =>
      filesRequest(CHANNEL_FILE_METHODS.read, ctx.params),
    )
    .onRequest(CHANNEL_FILE_METHODS.release, ChannelFilesScopeSchema, (ctx) =>
      filesRequest(CHANNEL_FILE_METHODS.release, ctx.params),
    )
    .onRequest(acp.methods.agent.session.setConfigOption, (ctx) =>
      withIdentity(async (db, identity) => {
        await requireSession(db, identity, ctx.params.sessionId);
        return setAgentSessionConfiguration(
          db,
          { ...ctx.params, agentId: identity.agentId, kind: "config" },
          (update) =>
            ctx.client.notify(acp.methods.client.session.update, {
              sessionId: ctx.params.sessionId,
              update,
            }),
        ) as Promise<acp.SetSessionConfigOptionResponse>;
      }),
    )
    .onRequest(acp.methods.agent.session.setMode, (ctx) =>
      withIdentity(async (db, identity) => {
        await requireSession(db, identity, ctx.params.sessionId);
        return setAgentSessionConfiguration(
          db,
          { ...ctx.params, agentId: identity.agentId, kind: "mode" },
          (update) =>
            ctx.client.notify(acp.methods.client.session.update, {
              sessionId: ctx.params.sessionId,
              update,
            }),
        );
      }),
    )
    .onRequest(acp.methods.agent.session.prompt, (ctx) =>
      withIdentity(async (db, identity) => {
        await requireSession(db, identity, ctx.params.sessionId);

        const stopElicitation = registerSessionElicitationHandler(
          ctx.params.sessionId,
          async (request, context) => {
            if (
              (request.mode === "form" && !elicitationCapabilities?.form) ||
              (request.mode === "url" && !elicitationCapabilities?.url) ||
              !["form", "url"].includes(request.mode)
            )
              return { action: "decline" };
            await requireIdentity();
            await requireSession(db, identity, ctx.params.sessionId);
            const response = await ctx.client.request("elicitation/create", request, {
              cancellationSignal: context?.signal
                ? AbortSignal.any([ctx.signal, context.signal])
                : ctx.signal,
            });
            await requireIdentity();
            await requireSession(db, identity, ctx.params.sessionId);
            return response;
          },
          async (request, context) => {
            await requireIdentity();
            await requireSession(db, identity, ctx.params.sessionId);
            const response = await ctx.client.request(
              acp.methods.client.session.requestPermission,
              request,
              {
                cancellationSignal: context?.signal
                  ? AbortSignal.any([ctx.signal, context.signal])
                  : ctx.signal,
              },
            );
            await requireIdentity();
            await requireSession(db, identity, ctx.params.sessionId);
            const outcome = response.outcome;
            if (
              outcome.outcome === "selected" &&
              !request.options.some((option) => option.optionId === outcome.optionId)
            )
              return { outcome: { outcome: "cancelled" } };
            return response;
          },
          options.answerWithinMs,
        );

        let stopReason: acp.StopReason = "end_turn";
        try {
          for await (const event of promptAgentSession(db, {
            agentId: identity.agentId,
            sessionId: ctx.params.sessionId,
            text: "",
            prompt: ctx.params.prompt,
            ...(ctx.params._meta?.channelFiles !== undefined
              ? {
                  channelFiles: ChannelFilesPromptBindingSchema.parse(
                    ctx.params._meta.channelFiles,
                  ),
                }
              : {}),
          })) {
            switch (event.type) {
              case "session_update":
                await ctx.client.notify(acp.methods.client.session.update, {
                  sessionId: ctx.params.sessionId,
                  update: event.update,
                });
                break;
              case "permission_request":
                relayPermissionRequestToConsumer(
                  dbPromise,
                  ctx.client,
                  ctx.params.sessionId,
                  event,
                );
                break;
              case "permission_resolved":
                // No ACP-native notification for this — it is purely dashboard
                // display; the consumer already knows its own answer.
                break;
              case "note":
                // Consumer content is validated before dispatch and never silently
                // downgraded. Even if a dashboard-only note appeared, ACP has no
                // notification for a client-side remark, and forwarding it as an
                // `agent_message_chunk` would put the Router's words in the
                // agent's mouth.
                break;
              case "turn_ended":
                stopReason = event.stopReason;
                break;
              case "session_ended":
                if (event.agentFailure) {
                  const data = agentTurnFailureData(event.agentFailure);
                  throw event.agentFailure === "sign_in"
                    ? acp.RequestError.authRequired(data)
                    : new acp.RequestError(
                        -32603,
                        "The agent ended this turn with an error.",
                        data,
                      );
                }
                throw new Error(event.reason);
              default: {
                const exhaustive: never = event;
                throw new Error(`unhandled session event: ${JSON.stringify(exhaustive)}`);
              }
            }
          }
          return { stopReason };
        } finally {
          stopElicitation();
        }
      }),
    )
    .onNotification(acp.methods.agent.session.cancel, (ctx) =>
      withIdentity(async (db, identity) => {
        await requireSession(db, identity, ctx.params.sessionId);
        await cancelAgentTurn(db, { agentId: identity.agentId, sessionId: ctx.params.sessionId });
      }),
    );
}
