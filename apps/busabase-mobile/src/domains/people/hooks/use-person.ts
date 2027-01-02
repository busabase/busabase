import { skipToken, type UseQueryResult, useQuery } from "@tanstack/react-query";
import type { PersonVO } from "busabase-contract/domains/people/types";
import type { UserRefVO } from "busabase-contract/types";
import { openTasksOf } from "busabase-core/domains/people/describe-person";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { useConnection } from "~/connection/connection-store";
import { useTaskPage } from "~/domains/tasks/hooks/use-tasks";
import { useMobileQueryRecovery } from "~/domains/workspace/hooks/use-mobile-query-recovery";
import { usePeopleCopy } from "./use-people-copy";

const NOT_CONNECTED: { queryKey: readonly string[]; queryFn: typeof skipToken } = {
  queryKey: ["no-connection", "people"],
  queryFn: skipToken,
};

/** Who somebody is. What is known already is shown until it is there, and when it is not. */
export function usePerson(id: string, enabled = true): UseQueryResult<PersonVO> {
  const buda = useBusabaseOrpc();
  const options = buda?.orpc.spaces.person.queryOptions({ input: { id } });
  useMobileQueryRecovery(options && enabled ? [options.queryKey] : []);
  return useQuery<PersonVO>(
    options && enabled ? { ...options, retry: false, staleTime: 60_000 } : NOT_CONNECTED,
  );
}

export const useOpenTaskCount = (id: string, enabled = true): number | undefined =>
  useTaskPage({ ...openTasksOf(id), pageSize: 1 }, enabled).data?.total;

/** Whoever is looking. They are not offered to ask themselves. */
export function useViewerId(): string | undefined {
  return useConnection().state.connection?.cloudUser?.id;
}

/** The name behind an id that came without one. */
export function useNameOfId(enabled: boolean): (id: string) => string {
  const buda = useBusabaseOrpc();
  const { nameOf } = usePeopleCopy();
  const { data } = useQuery<UserRefVO[]>(
    buda && enabled ? { ...buda.orpc.spaces.members.queryOptions(), retry: false } : NOT_CONNECTED,
  );
  return (id) =>
    nameOf(
      data?.find((member) => member.id === id),
      id,
    );
}
