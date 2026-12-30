import { useQueryClient } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { RecordVO } from "busabase-contract/types";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import type { useRecordsPageQuery } from "./use-records-page-query";

const NAVIGATION_SKELETON_DELAY_MS = 200;

export interface RecordNavigationState {
  currentIndex: number;
  total: number | null;
  canGoPrevious: boolean;
  canGoNext: boolean;
  isNavigating: boolean;
  direction: "previous" | "next" | null;
  showSkeleton: boolean;
  goPrevious: () => Promise<void>;
  goNext: () => Promise<void>;
  cancel: () => void;
}

interface NavigationOptions {
  scope: string;
  recordId: string | null;
  orpc: BusabaseQueryUtils;
  pages: ReturnType<typeof useRecordsPageQuery>;
  onNavigate: (record: RecordVO, page: number) => void;
}

/** Walk the grid's exact server order. The dashboard's merged records also contain linked rows. */
export const useRecordNavigation = ({
  scope,
  recordId,
  orpc,
  pages,
  onNavigate,
}: NavigationOptions): RecordNavigationState | undefined => {
  const queryClient = useQueryClient();
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const request = useRef<{ timer: ReturnType<typeof setTimeout> } | null>(null);
  const [direction, setDirection] = useState<RecordNavigationState["direction"]>(null);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const clearRequest = useCallback(() => {
    if (request.current) clearTimeout(request.current.timer);
    request.current = null;
  }, []);
  const cancel = useCallback(() => {
    clearRequest();
    setDirection(null);
    setShowSkeleton(false);
  }, [clearRequest]);
  // A late response must not reopen a closed dialog or return to an old view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scope and record define the lifetime of a navigation.
  useLayoutEffect(() => {
    setDirection(null);
    setShowSkeleton(false);
    return clearRequest;
  }, [scope, recordId, clearRequest]);

  const { query, readsOwnRecords, pageOptions } = pages;
  const page = query.data;
  if (!recordId || readsOwnRecords || query.isPlaceholderData || !page || page.total <= 1) {
    return undefined;
  }
  const index = page.records.findIndex((row) => row.id === recordId);
  if (index < 0) return undefined;

  const canGoPrevious = index > 0 || page.page > 1;
  const canGoNext = index + 1 < page.records.length || page.page < page.totalPages;
  const move = async (step: -1 | 1) => {
    if (request.current || !(step === 1 ? canGoNext : canGoPrevious)) return;
    // Start one timer for the whole interaction, including any page boundary read.
    const token = {
      timer: setTimeout(() => setShowSkeleton(true), NAVIGATION_SKELETON_DELAY_MS),
    };
    request.current = token;
    setDirection(step === 1 ? "next" : "previous");
    try {
      let target: RecordVO | undefined = page.records[index + step];
      let targetPage = page.page;
      if (!target) {
        targetPage += step;
        const adjacent = await queryClient.fetchQuery({
          ...pageOptions(targetPage),
          staleTime: 0,
          retry: false,
        });
        if (request.current !== token) return;
        target = adjacent.records.at(step === 1 ? 0 : -1);
      }
      if (!target || target.id === recordId)
        throw new Error(messages.recordView.recordNotFoundBody);
      // Compact table cells can have omitted values. Only commit the new URL
      // after this exact record's full read is available in the query cache.
      const detail = await queryClient.fetchQuery({
        ...orpc.records.get.queryOptions({ input: { recordId: target.id } }),
        staleTime: 0,
        retry: false,
      });
      if (request.current !== token) return;
      if (detail.id !== target.id || detail.status === "archived") {
        throw new Error(messages.recordView.recordNotFoundBody);
      }
      onNavigate(detail, targetPage);
    } catch (error) {
      if (request.current !== token) return;
      toast.error(presentCoreError(messages, locale, error, messages.shell.operationFailed));
      void query.refetch();
    } finally {
      if (request.current === token) cancel();
    }
  };

  return {
    currentIndex: (page.page - 1) * page.pageSize + index,
    total: page.totalCapped ? null : page.total,
    canGoPrevious,
    canGoNext,
    isNavigating: direction !== null,
    direction,
    showSkeleton,
    goPrevious: () => move(-1),
    goNext: () => move(1),
    cancel,
  };
};
