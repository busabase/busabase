import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { RecordVO } from "busabase-contract/types";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { SUBMITTED_BY } from "~/domains/review/utils/submitted-by";
import { useCurrentWorkspaceScope } from "~/domains/workspace/hooks/use-current-workspace-scope";
import { invalidateWorkspaceWrite } from "~/domains/workspace/utils/invalidate-workspace-write";
import { pendingChangeRequestId } from "../utils/change-request-result";

interface MoveRecordInput {
  record: RecordVO;
  fieldSlug: string;
  value: string | null;
  message: string;
}

/**
 * Move a card to another column: a change request that merges at once for
 * someone who may write, and waits for review for someone who may only propose.
 * `onMoved` gets the pending request's id, or `null` when the move is live.
 *
 * Only the one field is sent. The server merges it into the record's current
 * values, so a move never writes back the other fields this phone read earlier.
 */
export function useMoveRecord(onMoved: (pendingRequestId: string | null) => void) {
  const busabase = useBusabaseOrpc();
  const currentScope = useCurrentWorkspaceScope(busabase?.scopeKey);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async ({
      workspace,
      record,
      fieldSlug,
      value,
      message,
    }: MoveRecordInput & { workspace: NonNullable<typeof busabase> }) =>
      workspace.client.records.changeRequest({
        operation: "update",
        recordId: record.id,
        fields: { [fieldSlug]: value },
        autoMerge: true,
        message,
        author: SUBMITTED_BY,
      }),
    onSuccess: (outcome, { workspace }) => {
      invalidateWorkspaceWrite(queryClient, workspace, outcome);
      if (currentScope.current !== workspace.scopeKey) return;
      onMoved(pendingChangeRequestId(outcome));
    },
  });
  return {
    error: mutation.error,
    moving: mutation.isPending,
    reset: mutation.reset,
    move: (input: MoveRecordInput) => {
      if (busabase && !mutation.isPending) mutation.mutate({ ...input, workspace: busabase });
    },
  };
}
