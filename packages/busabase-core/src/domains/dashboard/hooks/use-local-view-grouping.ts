import {
  type ApiKeyPermissionLevel,
  hasApiKeyLevel,
} from "busabase-contract/access-control/api-key-level";
import type { ViewGroupByVO, ViewVO } from "busabase-contract/types";
import { useCallback, useEffect, useState } from "react";

/** A reader's presentation override, shared by the page query and grid. */
export function useLocalViewGrouping(
  view: ViewVO | null,
  baseId: string | undefined,
  permission: ApiKeyPermissionLevel,
  isAnon = false,
) {
  const [local, setLocal] = useState<{
    viewId: string;
    baseId: string;
    groupBy: ViewGroupByVO[];
  } | null>(null);
  const canGroupLocally = Boolean(
    view?.id && baseId && (isAnon || !hasApiKeyLevel(permission, "changeRequest")),
  );
  const effectiveView =
    canGroupLocally && view && local?.viewId === view.id && local.baseId === baseId
      ? { ...view, config: { ...view.config, groupBy: local.groupBy } }
      : view;
  // biome-ignore lint/correctness/useExhaustiveDependencies: overrides belong only to this view and permission context.
  useEffect(() => {
    setLocal(null);
  }, [view?.id, baseId, permission, isAnon]);
  const viewId = view?.id;
  const setGrouping = useCallback(
    (groupBy: ViewGroupByVO[]) => {
      if (viewId && baseId && canGroupLocally) setLocal({ viewId, baseId, groupBy });
    },
    [viewId, baseId, canGroupLocally],
  );
  return { effectiveView, setGrouping, canGroupLocally };
}
