"use client";

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { Inbox } from "lucide-react";
import type { ReactNode } from "react";
import { fmt } from "../../../i18n";
import { ListPage } from "../../dashboard/components/list-page";
import { EmptyState } from "../../dashboard/components/primitives";
import { useWaitingOf } from "../hooks/use-waiting-of";
import type { WaitingArea } from "../utils/waiting-view";
import { NeedRow, OpenReviews, Partly, useWaitingCopy } from "./waiting-row";

/** What stops without the reader, the urgent things on top: the Inbox, or one area of it. */
export function WaitingListPage({
  area,
  isInbox = false,
  orpc,
  toolbar,
}: {
  area: WaitingArea | null;
  isInbox?: boolean;
  orpc: BusabaseQueryUtils;
  toolbar: ReactNode;
}) {
  const { copy, whyFailed } = useWaitingCopy();
  const { count, error, isError, isPending, isUnknown, items, refetch, waiting } = useWaitingOf(
    orpc,
    area,
  );
  const left = count - items.length;
  const isPartly = waiting?.incomplete === true;
  const openReviews =
    area === null || area === "changes" ? (
      <OpenReviews count={waiting?.openReviews?.count} />
    ) : null;
  return (
    <ListPage
      empty={
        <>
          {isInbox && area === null ? (
            <EmptyState body={copy.emptyBody} icon={Inbox} title={copy.empty} />
          ) : (
            <EmptyState body={copy.yourTurnEmptyBody} icon={Inbox} title={copy.yourTurnEmpty} />
          )}
          {openReviews}
        </>
      }
      errorBody={isUnknown ? copy.incomplete : whyFailed(error, copy.loadFailed)}
      groups={[
        {
          count,
          items: (
            <div className="grid gap-2">
              <ul className="grid gap-2" data-testid="waiting-list">
                {items.map((item) => (
                  <NeedRow
                    item={item}
                    key={`${item.kind}:${item.id}`}
                    orpc={orpc}
                    showArea={area === null}
                  />
                ))}
              </ul>
              {left > 0 ? (
                <p className="px-1 text-muted-foreground text-xs">
                  {fmt(copy.more, { count: left })}
                </p>
              ) : null}
              {openReviews}
              {isPartly ? <Partly onRetry={() => void refetch()} /> : null}
            </div>
          ),
        },
      ]}
      isError={isUnknown || (isError && !waiting)}
      isLoading={isPending}
      onRetry={() => void refetch()}
      toolbar={toolbar}
    />
  );
}
