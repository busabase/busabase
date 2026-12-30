import {
  skipToken,
  type UseQueryResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  CreatePersonalTaskInput,
  ListPersonalTasksInput,
  PersonalTaskPageVO,
  UpdatePersonalTaskInput,
} from "busabase-contract/domains/personal-tasks/types";
import { isMissingRouteError } from "~/api/mobile-api-compat";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { useMobileQueryRecovery } from "~/domains/workspace/hooks/use-mobile-query-recovery";

const NOT_CONNECTED: { queryKey: readonly string[]; queryFn: typeof skipToken } = {
  queryKey: ["no-connection", "personal-tasks"],
  queryFn: skipToken,
};

export function usePersonalTaskPage(
  input: ListPersonalTasksInput,
  enabled = true,
): UseQueryResult<PersonalTaskPageVO> {
  const buda = useBusabaseOrpc();
  const options = buda?.orpc.personalTasks.list.queryOptions({ input });
  useMobileQueryRecovery(options && enabled ? [options.queryKey] : []);
  return useQuery<PersonalTaskPageVO>(
    options && enabled
      ? {
          ...options,
          retry: (count: number, error: unknown) => !isMissingRouteError(error) && count < 1,
        }
      : NOT_CONNECTED,
  );
}

export function usePersonalTaskActions() {
  const buda = useBusabaseOrpc();
  const queryClient = useQueryClient();
  const connected = () => {
    if (!buda) throw new Error("Not connected");
    return buda.client.personalTasks;
  };
  const onSettled = async () => {
    if (!buda) return;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: buda.orpc.personalTasks.key() }),
      queryClient.invalidateQueries({ queryKey: buda.orpc.waiting.key() }),
    ]);
  };
  return {
    create: useMutation({
      mutationFn: (input: CreatePersonalTaskInput) => connected().create(input),
      onSettled,
    }),
    change: useMutation({
      mutationFn: (input: UpdatePersonalTaskInput) => connected().update(input),
      onSettled,
    }),
    remove: useMutation({
      mutationFn: (personalTaskId: string) => connected().remove({ personalTaskId }),
      onSettled,
    }),
  };
}
