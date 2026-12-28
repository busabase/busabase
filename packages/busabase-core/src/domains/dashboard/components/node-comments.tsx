"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { Button } from "kui/button";
import { MessageSquare } from "lucide-react";
import { useEffect, useMemo } from "react";
import { useLocation, useSearch } from "wouter";
import { fmt, useCoreI18n } from "../../../i18n";
import { COMMENT_QUERY_PARAM } from "../../../logic/comment-mentions";
import { ContentTasks, ContentTasksButton } from "../../tasks/components/content-tasks";
import { commentsClientFromOrpc } from "../helpers/comments-client";
import { registerSidePanelTab, type SidePanelTabProps } from "../side-panel-registry";
import { useSidePanelStore } from "../store/side-panel-store";
import { useIsAnonymousVisitor } from "../visitor-context";
import { SubjectCommentThread } from "./comments";

const NODE_COMMENTS_TAB_TYPE = "node-comments";

interface NodeCommentsPayload {
  nodeId: string;
  nodeName: string;
  /** Scroll to and highlight this comment, when arriving from a mention. */
  commentId?: string;
}

export const openNodeCommentsTab = (
  nodeId: string,
  nodeName: string,
  title: string,
  commentId?: string,
): void => {
  const id = `${NODE_COMMENTS_TAB_TYPE}-${nodeId}`;
  const payload: NodeCommentsPayload = { nodeId, nodeName, commentId };
  const store = useSidePanelStore.getState();
  store.openTab({ id, type: NODE_COMMENTS_TAB_TYPE, title, payload });
  // `openTab` keeps the payload of a tab that is already open.
  if (commentId) store.updateTabPayload(id, payload);
};

/**
 * Comments on the node being viewed, with the number of open discussions.
 * Hidden on a phone, where the topbar has no room left; `NodeActionsMenu`
 * carries the same entry there. A link holder sees no comments at all.
 */
export function NodeCommentsButton({
  nodeId,
  nodeName,
  orpc,
}: {
  nodeId: string;
  nodeName: string;
  orpc: BusabaseQueryUtils;
}) {
  const messages = useCoreI18n();
  const isAnonymous = useIsAnonymousVisitor();
  const [location, setLocation] = useLocation();
  const search = useSearch();
  const countQuery = useQuery({
    enabled: !isAnonymous,
    queryFn: () => orpc.comments.count.call({ subjectId: nodeId, subjectType: "node" }),
    // Under the thread's own key, so posting or resolving refreshes both.
    queryKey: ["busabase", "comments", "node", nodeId, "count"],
  });

  const tabTitle = `${messages.comments.comments} · ${nodeName}`;
  // A mention links to `?comment=<id>`. Used once and taken out of the address,
  // or it would follow the reader to the next node.
  const linkedCommentId = new URLSearchParams(search).get(COMMENT_QUERY_PARAM);
  useEffect(() => {
    if (!linkedCommentId || isAnonymous) return;
    openNodeCommentsTab(nodeId, nodeName, tabTitle, linkedCommentId);
    const rest = new URLSearchParams(search);
    rest.delete(COMMENT_QUERY_PARAM);
    const nextSearch = rest.toString();
    setLocation(nextSearch ? `${location}?${nextSearch}` : location, { replace: true });
  }, [isAnonymous, linkedCommentId, location, nodeId, nodeName, search, setLocation, tabTitle]);

  if (isAnonymous) return null;
  const unresolved = countQuery.data?.unresolved ?? 0;
  const label =
    unresolved > 0
      ? fmt(messages.comments.openDiscussions, { count: String(unresolved) })
      : messages.comments.comments;
  const open = () => openNodeCommentsTab(nodeId, nodeName, tabTitle);
  return (
    <>
      <ContentTasksButton
        content={{ nodeId, recordId: null, name: nodeName }}
        onOpen={open}
        orpc={orpc}
      />
      <Button
        aria-label={label}
        className="h-8 min-w-8 gap-1 px-2 text-muted-foreground shadow-none hover:bg-muted/70 hover:text-foreground max-sm:hidden"
        data-node-comments-button=""
        onClick={open}
        title={label}
        type="button"
        variant="ghost"
      >
        <MessageSquare className="size-3.5" />
        {unresolved > 0 ? <span className="text-xs tabular-nums">{unresolved}</span> : null}
      </Button>
    </>
  );
}

function NodeCommentsSidePanel({ orpc, payload }: SidePanelTabProps) {
  const messages = useCoreI18n();
  const { commentId, nodeId, nodeName } = payload as NodeCommentsPayload;
  const client = useMemo(() => commentsClientFromOrpc(orpc), [orpc]);
  return (
    <div className="h-full overflow-auto p-4" data-node-comments-panel="">
      <div className="mb-6">
        <ContentTasks
          content={{ nodeId, recordId: null, name: nodeName }}
          key={nodeId}
          orpc={orpc}
        />
      </div>
      <h2 className="mb-2 font-semibold text-sm">{messages.comments.comments}</h2>
      <SubjectCommentThread
        client={client}
        emptyLabel={messages.comments.noCommentsNode}
        highlightCommentId={commentId}
        key={nodeId}
        subjectId={nodeId}
        subjectType="node"
      />
    </div>
  );
}

// Registered when the workbench loads (see `dashboard/index.tsx`), before any
// node page has been visited: an unregistered tab type renders a blank panel.
registerSidePanelTab(NODE_COMMENTS_TAB_TYPE, NodeCommentsSidePanel);
