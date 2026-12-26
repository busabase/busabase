import "server-only";

import { getContextSpaceId } from "../../../context";
import { resolveVisibleNode } from "../../../logic/node-resolve";
import { cancelAgentSession } from "../../agents/logic/agent-session-manager";
import { answerAgentTurn, pollAgentTurn, startAgentTurn } from "../../agents/logic/agent-turn";
import {
  buildWorkflowAgentMessage,
  type WorkflowAgentAnswer,
  type WorkflowAgentCall,
  type WorkflowAgentPoll,
  type WorkflowAgentStart,
  type WorkflowAgentTurn,
  workflowAgentMessageMarker,
} from "./runs";

/**
 * The Agent step's side of `agents/logic/agent-turn.ts`: what a run and a step
 * say about a message. How it is sent and read is the Agents domain's.
 */

const skillName = async (skill: WorkflowAgentCall["skill"]): Promise<string | null> => {
  if (!skill) return null;
  try {
    return (await resolveVisibleNode(skill.nodeId, "skill")).name;
  } catch {
    // The node id still tells the agent where to look.
    return null;
  }
};

/** Open (or go on in) the conversation and send the run's message. Never throws. */
export const startWorkflowAgent = (call: WorkflowAgentCall): Promise<WorkflowAgentStart> =>
  startAgentTurn({
    agentSlug: call.agentSlug,
    buildMessage: async () =>
      buildWorkflowAgentMessage(call, {
        spaceId: getContextSpaceId(),
        skillName: await skillName(call.skill),
      }),
    access: call.access,
    commandId: call.commandId,
    marker: workflowAgentMessageMarker(call.runId, call.stepId),
    sessionId: call.sessionId,
    whenUnusable: "open_new",
    since: call.since,
  });

/** Where this run's turn is. Throws only when storage does. */
export const pollWorkflowAgent = ({
  runId,
  stepId,
  ...turn
}: WorkflowAgentTurn): Promise<WorkflowAgentPoll> =>
  pollAgentTurn({ ...turn, marker: workflowAgentMessageMarker(runId, stepId) });

/** Answer one question on the person's behalf. Throws when the agent does not take it. */
export const answerWorkflowAgent = (
  turn: WorkflowAgentTurn,
  answer: WorkflowAgentAnswer,
): Promise<void> => answerAgentTurn(turn, answer);

/** Stop the agent's current turn, keeping the conversation. Never throws. */
export const cancelWorkflowAgentTurn = async (sessionId: string): Promise<void> => {
  try {
    await cancelAgentSession(sessionId);
  } catch (error) {
    console.warn(
      "[busabase] could not stop an Agent step's turn",
      sessionId,
      error instanceof Error ? error.message : "",
    );
  }
};
