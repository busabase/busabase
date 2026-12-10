import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { useEffect, useRef } from "react";
import { formatDashboardDocumentTitle } from "../helpers/document-title";

interface DashboardDocumentTitleOptions {
  formNodeId: string | null;
  isLoading: boolean;
  isPublicViewer: boolean;
  orpc: BusabaseQueryUtils;
  pageTitle: string;
}

/** Only the main route owns the tab title; side-panel previews never participate. */
export const useDashboardDocumentTitle = ({
  formNodeId,
  isLoading,
  isPublicViewer,
  orpc,
  pageTitle,
}: DashboardDocumentTitleOptions): void => {
  // Share the detail view's query, including its refetches after a title edit.
  // Public viewers cannot query nodes.get, but the Form name is public-safe.
  // Members keep the workbench's node title, including its host suffix.
  const formQuery = useQuery({
    ...orpc.forms.getByNode.queryOptions({ input: { nodeId: formNodeId ?? "" } }),
    enabled: Boolean(formNodeId) && isPublicViewer,
    retry: false,
  });
  const initialDocumentTitle = useRef<string | null>(null);

  useEffect(() => {
    // Even for members, the first server-rendered title may be the public Form
    // name, pipes included. Keep the Form route identity and read the host's
    // own metadata instead of parsing that name as a brand suffix.
    if (initialDocumentTitle.current === null) {
      const hostName =
        document.querySelector<HTMLMetaElement>('meta[property="og:site_name"]')?.content ||
        document.querySelector<HTMLMetaElement>('meta[name="application-name"]')?.content;
      initialDocumentTitle.current = formNodeId
        ? hostName
          ? ` | ${hostName}`
          : ""
        : document.title;
    }
    if (formNodeId && isPublicViewer && !formQuery.isError) {
      if (formQuery.data) document.title = formQuery.data.name;
      return;
    }
    if (!isLoading) {
      document.title = formatDashboardDocumentTitle(pageTitle, initialDocumentTitle.current);
    }
  }, [formNodeId, formQuery.data, formQuery.isError, isLoading, isPublicViewer, pageTitle]);
};
