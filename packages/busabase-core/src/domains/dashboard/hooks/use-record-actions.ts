import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { RecordUpdateChangeRequestResult } from "busabase-contract/api-client";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { RecordVO } from "busabase-contract/types";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useCoreLocale } from "../../../i18n";
import { recordEditMessages } from "../../../i18n/record-edit";
import { requestDashboardNavigation } from "../helpers/navigation-history";
import type { RecordSubmitOptions } from "../helpers/view-types";

interface Options {
  orpc: BusabaseQueryUtils;
  scope: string;
  recordId?: string | null;
  requestRecordUpdate: (
    record: RecordVO,
    fields: Record<string, unknown>,
    options: { autoMerge: boolean; baseCommitId: string },
  ) => Promise<RecordUpdateChangeRequestResult>;
  refresh: (ids: readonly string[]) => Promise<void>;
  refreshChangeRequests: (ids: readonly string[]) => Promise<void>;
  navigate: (href: string) => void;
}

/** Both surfaces share the same pending request, even across a close and reopen. */
export function useRecordActions({
  orpc,
  scope,
  recordId,
  requestRecordUpdate,
  refresh,
  refreshChangeRequests,
  navigate,
}: Options) {
  const copy = recordEditMessages[useCoreLocale()];
  const cache = useQueryClient();
  const [deletes, setDeletes] = useState<ReadonlyMap<string, string>>(() => new Map());
  const key = JSON.stringify([scope, recordId]);
  const requestId = deletes.get(key);
  const { data: proposal } = useQuery({
    ...orpc.changeRequests.get.queryOptions({ input: { changeRequestId: requestId ?? "" } }),
    enabled: !!requestId,
    staleTime: 0,
  });
  const finished =
    !!proposal &&
    proposal.id === requestId &&
    ["merged", "rejected", "abandoned", "conflict"].includes(proposal.status);
  useEffect(() => {
    if (!finished) return;
    setDeletes((current) => {
      if (current.get(key) !== requestId) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });
  }, [key, requestId, finished]);

  const onDeleteSubmitted = async (id: string, changeRequestId: string) => {
    setDeletes((current) => new Map(current).set(JSON.stringify([scope, id]), changeRequestId));
    await refreshChangeRequests([id]);
  };

  const onSubmitUpdate = async (
    record: RecordVO,
    fields: Record<string, unknown>,
    options?: RecordSubmitOptions,
  ) => {
    let result: RecordUpdateChangeRequestResult;
    try {
      result = await requestRecordUpdate(record, fields, {
        autoMerge: options?.mergeImmediately === true,
        baseCommitId: record.headCommitId,
      });
    } catch (error) {
      // Keep the user's draft pinned to its original commit, but let Discard
      // return to the winning revision even if the live event was missed.
      if (error instanceof Error && "code" in error && error.code === "CONFLICT") {
        await refresh([record.id]);
      }
      throw error;
    }
    const detailKey = orpc.records.get.queryOptions({ input: { recordId: record.id } }).queryKey;
    if (result.materialized) {
      cache.setQueryData<RecordVO>(detailKey, result);
      toast.success(copy.saved, { position: "bottom-center" });
    } else {
      toast.success(copy.submitted, {
        position: "bottom-center",
        // The host toaster sits outside Radix's modal pointer boundary.
        actionButtonStyle: { pointerEvents: "auto" },
        action: {
          label: copy.viewRequest,
          // A new draft may have opened since this proposal was submitted.
          onClick: () => requestDashboardNavigation(() => navigate(`/inbox/${result.id}`)),
        },
      });
    }
    // A failed background read cannot make a successful write retryable.
    try {
      if (result.materialized) await refresh([record.id]);
      else await refreshChangeRequests([record.id]);
      if (cache.getQueryState(detailKey)?.status === "error") {
        if (result.materialized) cache.setQueryData<RecordVO>(detailKey, result);
        toast.error(copy.refreshFailed);
      }
    } catch {
      toast.error(copy.refreshFailed);
    }
  };
  return { deletePending: !!requestId && !finished, onDeleteSubmitted, onSubmitUpdate };
}
