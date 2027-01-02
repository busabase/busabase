export type { AcprouterContext, Context } from "./context";
export {
  getContextDb,
  LOCAL_OWNER_ID,
  resolveOwnerId,
  runWithLocalContext,
  runWithMemberContext,
} from "./context";
export { type OpenWebSocketLike, streamFromWebSocket } from "./domains/agents/logic/acp-ws-stream";
export {
  decryptAgentApiKey,
  encryptAgentApiKey,
} from "./domains/agents/logic/agent-credential-crypto";
export {
  getAgentByMachineId,
  listAgents,
  markAgentsDisconnected,
  removeAgent,
  toAgentVO,
  type UpsertBridgedAgentInput,
  upsertBridgedAgent,
} from "./domains/agents/logic/agents-logic";
export {
  type BudaOAuthState,
  createBudaOAuthState,
  readBudaOAuthState,
} from "./domains/agents/logic/buda-oauth-state";
export {
  createConsumerAcpAgentApp,
  resolveConsumerAcpAuth,
} from "./domains/agents/logic/consumer-acp-connection";
export {
  type ConsumerAcpSocketLike,
  closeConsumerAcpConnection,
  getConsumerAcpConnections,
  listConsumerAcpConnections,
  registerConsumerAcpConnection,
  unregisterConsumerAcpConnection,
} from "./domains/agents/logic/consumer-acp-registry";
export {
  type ActivateEnrollmentCompletionResult,
  activateEnrollmentCompletion,
  isConsumerApiKeyLive,
  listConsumerApiKeys,
  mintConsumerApiKey,
  type RegisterConsumerKeyHashResult,
  reconcileConsumerAcpConnections,
  registerConsumerKeyHash,
  resolveConsumerApiKeyId,
  revokeConsumerApiKey,
  validateConsumerApiKey,
} from "./domains/agents/logic/consumer-api-keys-logic";
export {
  type AttachGrantConsumerKeyParams,
  type AttachGrantConsumerKeyResult,
  attachGrantConsumerKey,
  listGrantRouterAgents,
  revokeGrantConsumerKey,
} from "./domains/agents/logic/grant-consumer-keys-logic";
export { revokeRouterEnrollmentGrantCascadeCore } from "./domains/agents/logic/grant-revocation-cascade-core";
export {
  acceptMachineBridgeConnection,
  MACHINE_BRIDGE_CLOSE_CODE,
  type PresentedBridgeCredential,
} from "./domains/agents/logic/machine-bridge-connection";
export {
  getMachineBridge,
  type MachineBridge,
  registerMachineBridge,
  unregisterMachineBridge,
} from "./domains/agents/logic/machine-bridge-registry";
export {
  type BridgeCredentialCheckResult,
  cleanupAbandonedEnrollmentCompletions,
  type GrantEnrollmentStatus,
  getGrantEnrollmentStatus,
  getMachineOwnerId,
  listMachines,
  machineExists,
  markMachineOffline,
  markMachineOnline,
  mintEnrollmentToken,
  mintGrantEnrollmentToken,
  RedeemEnrollmentTokenError,
  type RevokeEnrollmentDeviceResult,
  redeemEnrollmentToken,
  revokeEnrollmentDevice,
  type VerifyLiveGrantFn,
  verifyMachineBridgeCredential,
} from "./domains/agents/logic/machines-logic";
export {
  type AcprouterPurgeCounts,
  type AcprouterPurgeResult,
  emptyAcprouterPurgeCounts,
  purgeAcprouterConsumerKeyData,
  purgeAcprouterOwnerData,
} from "./domains/agents/logic/owner-data-purge";
export {
  fetchProtocolMatrix,
  fetchRegistry,
  getAgentCatalog,
  type RegistryAgentEntry,
  type RegistryCapabilities,
  type RegistryDistribution,
} from "./domains/agents/logic/registry-sync";
export { resolveRemoteAcpBearerToken } from "./domains/agents/logic/remote-agent-credential";
export {
  type ConnectOAuthRemoteAcpAgentInput,
  type ConnectRemoteAcpAgentInput,
  connectOAuthRemoteAcpAgent,
  connectRemoteAcpAgent,
  dialRemoteAcpSocket,
  getAgentCredentialById,
  getBudaOAuthOrigin,
  performAcpInitializeHandshake,
} from "./domains/agents/logic/remote-agents-logic";
export {
  closeRemoteSessionConnection,
  getRemoteSessionConnection,
  type RemoteSessionConnection,
  registerRemoteSessionConnection,
} from "./domains/agents/logic/remote-session-registry";
export {
  appendSessionEvent,
  listSessionEvents,
  MAX_EVENTS_PER_SESSION,
  maybeSweepAgentSessionEvents,
  OPPORTUNISTIC_SWEEP_INTERVAL_MS,
  RETENTION_WINDOW_MS,
  type RetentionSweepOptions,
  type RetentionSweepResult,
  readOwnedSessionHistoryPage,
  setSessionEventSweepOnSessionStart,
  sweepAgentSessionEvents,
} from "./domains/agents/logic/session-events-logic";
export {
  answerSessionPermission,
  DEFAULT_PERMISSION_TIMEOUT_MS,
  emitSessionTerminal,
  emitSessionUpdate,
  requestSessionPermission,
  resolveSessionPermission,
  type SessionStreamEvent,
  stopWatchingSession,
  toStreamEventVO,
  watchSession,
} from "./domains/agents/logic/session-relay-registry";
export {
  type InsertActiveSessionInput,
  insertActiveSession,
  markSessionActive,
  markSessionEnded,
  markSessionFailed,
  markSessionIdle,
} from "./domains/agents/logic/session-status-logic";
export {
  answerAgentSessionPermission,
  cancelAgentTurn,
  endAgentSession,
  promptAgentSession,
  startAgentSession,
} from "./domains/agents/logic/sessions-logic";
export {
  type BudaTokenResponse,
  parseBudaTokenResponse,
  safeJsonParse,
} from "./domains/agents/logic/stored-oauth-credential";
export { agentsRouter } from "./domains/agents/router";
