import "server-only";

/** Workflows that stopped until the caller says yes or no. */

import { inArray } from "drizzle-orm";
import { resolveUserRefs } from "../../../context";
import { busabaseNodes } from "../../../db/schema";
import { listStoredRunsWaitingForMe } from "../../workflow/logic/run-service";
import type { WaitingEntry, WaitingText } from "./types";

export const loadWorkflowApprovals = async (): Promise<WaitingEntry[]> => {
  const runs = await listStoredRunsWaitingForMe();
  const describe: WaitingEntry["describe"] = async (db, ids) => {
    const wanted = new Set(ids);
    const shown = runs.filter(({ runId }) => wanted.has(runId));
    const [nodes, users] = await Promise.all([
      db
        .select({ id: busabaseNodes.id, name: busabaseNodes.name, slug: busabaseNodes.slug })
        .from(busabaseNodes)
        .where(
          inArray(
            busabaseNodes.id,
            shown.map(({ workflowNodeId }) => workflowNodeId),
          ),
        ),
      resolveUserRefs(shown.map(({ startedBy }) => startedBy)),
    ]);
    const workflows = new Map(nodes.map((node) => [node.id, node]));
    return new Map(
      shown.map(({ runId, startedBy, stepLabel, workflowNodeId }): [string, WaitingText] => {
        const workflow = workflows.get(workflowNodeId);
        return [
          runId,
          {
            what: "A workflow stopped and waits for their approval.",
            from: users.get(startedBy) ?? null,
            via: null,
            text: stepLabel || null,
            place: workflow?.name ?? null,
            dueAt: null,
            href: workflow
              ? `/workflow/${encodeURIComponent(workflow.slug)}#approval-${runId}`
              : null,
            agentMay: "Say where it stopped and what it did so far (workflows.get).",
            askFirst: "Approve or reject it (workflows.decide), or give them the link.",
            comment: null,
            task: null,
          },
        ];
      }),
    );
  };
  return runs.map(({ runId, since, startedBy }) => ({
    kind: "workflow_approval",
    id: runId,
    personId: startedBy,
    since,
    urgent: false,
    describe,
  }));
};
