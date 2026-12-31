"use client";

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { ReactNode } from "react";
import { useSearch } from "wouter";
import { useCoreI18n } from "../../../i18n";
import { taskLayoutHref } from "../../tasks/hooks/use-task-layout";
import { WaitingListPage } from "../../waiting/components/waiting-list-page";
import { useWaitingCopy } from "../../waiting/components/waiting-row";
import { useWaiting } from "../../waiting/hooks/use-waiting";
import { useAreaNames } from "../../waiting/hooks/use-waiting-of";
import {
  inboxHref,
  numbersOf,
  readInboxArea,
  WAITING_AREAS,
  type WaitingArea,
} from "../../waiting/utils/waiting-view";
import { changeListHref } from "../helpers/change-request-lists";
import { commentListHref } from "../helpers/comment-lists";
import { HomeSectionLink } from "./home-section";
import { ListTabs } from "./list-page";

/**
 * Everything that stops without the reader, from every page. It has no list of its
 * own: tasks, change requests and comments each have a page with all of theirs, and
 * what waits there for the reader is the same as here.
 */
export function InboxView({
  orpc,
  otherwise,
}: {
  orpc: BusabaseQueryUtils;
  /** On a server that is too old to say what waits. */
  otherwise: ReactNode;
}) {
  const { nav } = useCoreI18n();
  const { copy } = useWaitingCopy();
  const names = useAreaNames();
  const area = readInboxArea(useSearch());
  const { data: waiting } = useWaiting(orpc);
  if (waiting === null) return otherwise;
  const numbers = numbersOf(waiting);
  // From what waits for the reader to all there is. Not to "Your turn" there: that is this list.
  const pages: Record<WaitingArea, { href: string; label: string } | null> = {
    tasks: { href: taskLayoutHref("/tasks", "list"), label: copy.allTasks },
    changes: { href: changeListHref("review"), label: copy.allChanges },
    comments: { href: commentListHref("open"), label: copy.allComments },
    other: null,
  };
  const page = area && pages[area];
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <WaitingListPage
        area={area}
        isInbox
        orpc={orpc}
        toolbar={
          // On a narrow screen the tabs need the whole line.
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-x-3 gap-y-1 sm:flex-nowrap">
            <ListTabs<"all" | WaitingArea>
              active={area ?? "all"}
              label={nav.inbox}
              tabs={[
                { count: numbers.all, href: inboxHref("all"), key: "all", label: copy.all },
                // The rest has no page. It is there when something of it is.
                ...WAITING_AREAS.filter(
                  (key) => key !== "other" || numbers.other || key === area,
                ).map((key) => ({
                  count: numbers[key],
                  href: inboxHref(key),
                  key,
                  label: names[key],
                })),
              ]}
            />
            {page ? <HomeSectionLink {...page} /> : null}
          </div>
        }
      />
    </div>
  );
}
