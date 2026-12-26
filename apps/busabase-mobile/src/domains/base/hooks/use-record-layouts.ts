import AsyncStorage from "@react-native-async-storage/async-storage";
import { skipToken, useQuery } from "@tanstack/react-query";
import type { RecordLayoutVO } from "busabase-contract/types";
import { useCallback, useEffect, useState } from "react";
import { isMissingRouteError } from "~/api/mobile-api-compat";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";

const storageKey = (scope: string, baseId: string) =>
  `busabase-mobile.recordLayout.v1:${scope}:${baseId}`;

/**
 * The Base's named reading layouts and the one this person picked, remembered
 * per Base like the web's choice. `null` is the built-in default. Servers that
 * predate layouts simply have none.
 */
export function useRecordLayouts(baseId: string | undefined) {
  const api = useBusabaseOrpc();
  const key = api && baseId ? storageKey(api.scopeKey, baseId) : null;
  const [choice, setChoice] = useState<{ key: string | null; id: string | null }>({
    key: null,
    id: null,
  });

  useEffect(() => {
    if (!key) return;
    let live = true;
    void AsyncStorage.getItem(key)
      .catch(() => null)
      .then((id) => {
        if (live) setChoice({ key, id: id || null });
      });
    return () => {
      live = false;
    };
  }, [key]);

  const list = useQuery(
    api && baseId
      ? {
          ...api.orpc.bases.listRecordLayouts.queryOptions({ input: { baseId } }),
          staleTime: 60_000,
          retry: (count: number, error: unknown) => !isMissingRouteError(error) && count < 1,
        }
      : { queryKey: ["no-connection", "record-layouts", baseId], queryFn: skipToken },
  );
  const layouts: RecordLayoutVO[] = list.isError ? [] : (list.data ?? []);
  const chosenId = choice.key === key ? choice.id : null;
  const layout = layouts.find((item) => item.id === chosenId) ?? null;

  // A remembered layout that was archived or deleted falls back to the default.
  useEffect(() => {
    if (key && chosenId && list.isSuccess && !list.data.some((item) => item.id === chosenId)) {
      setChoice({ key, id: null });
      void AsyncStorage.removeItem(key).catch(() => undefined);
    }
  }, [key, chosenId, list.isSuccess, list.data]);

  const select = useCallback(
    (id: string | null) => {
      if (!key) return;
      setChoice({ key, id });
      void (id ? AsyncStorage.setItem(key, id) : AsyncStorage.removeItem(key)).catch(
        () => undefined,
      );
    },
    [key],
  );

  return { layouts, layout, select };
}
