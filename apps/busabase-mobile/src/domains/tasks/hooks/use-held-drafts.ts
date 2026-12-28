import { skipToken, useQueries } from "@tanstack/react-query";
import type { ChangeRequestVO } from "busabase-contract/types";
import { draftsToDecide } from "busabase-core/domains/tasks/utils/task-view";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { joinVersions } from "../utils/drafts-version";
import { useTask } from "./use-tasks";

/** Every change the same yes decides about, so nobody agrees to one they have not seen. */
export function useHeldDraftIds(changeRequest: ChangeRequestVO | null): string[] {
  const task = changeRequest?.task;
  const query = useTask(task?.heldForYou && task.id ? task.id : "");
  if (!changeRequest) return [];
  const ids = query.data
    ? draftsToDecide(query.data).map(({ changeRequestId }) => changeRequestId)
    : [];
  return ids.includes(changeRequest.id) ? ids : [changeRequest.id];
}

/**
 * What a yes on this screen is to, or null while something it covers is not on the
 * screen yet. Each change came with the version it was read at. When they differ,
 * one of them is out of date, and the server refuses what this returns: then
 * everything is read again and the person looks at that.
 */
export function useShownDraftsVersion(changeRequest: ChangeRequestVO): string | null {
  const buda = useBusabaseOrpc();
  const others = useHeldDraftIds(changeRequest).filter((id) => id !== changeRequest.id);
  const loaded = useQueries({
    queries: others.map((changeRequestId) =>
      buda
        ? buda.orpc.changeRequests.get.queryOptions({ input: { changeRequestId } })
        : { queryKey: ["no-connection", "change-request", changeRequestId], queryFn: skipToken },
    ),
  });
  return joinVersions([
    changeRequest.task?.draftsVersion,
    ...loaded.map(({ data }) => (data as ChangeRequestVO | undefined)?.task?.draftsVersion),
  ]);
}
