"use client";

import { useQuery } from "@tanstack/react-query";
import {
  type ApiKeyPermissionLevel,
  hasApiKeyLevel,
} from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { HtmlDocument } from "busabase-contract/domains/rich-node/types";
import type { NodeVO } from "busabase-contract/types";
import { Button } from "kui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "kui/tabs";
import { Eye, FileCode2 } from "lucide-react";
import { useEffect, useState } from "react";
import { fmt, useCoreI18n } from "../../../i18n";
import { NodeActionsMenu } from "../../dashboard/components/node-actions-menu";
import { NodeAgentPromptsButton } from "../../dashboard/components/node-agent-prompts-button";
import { NodeCommentsButton } from "../../dashboard/components/node-comments";
import { NodePinButton, nodeSidePanelTabId } from "../../dashboard/components/node-pin-button";
import {
  FullscreenPreviewSurface,
  PREVIEW_DETAIL_TAB_LIST_CLASS,
  PREVIEW_DETAIL_TAB_TRIGGER_CLASS,
  PreviewFullscreenButton,
  type PreviewFullscreenState,
  usePreviewFullscreen,
} from "../../dashboard/components/preview-fullscreen";
import { NodeDetailSkeleton } from "../../dashboard/components/skeletons";
import { asNodeDetail } from "../../dashboard/helpers/node-detail";
import { useNodePermissionLevel } from "../../dashboard/hooks/use-node-permission-level";
import { useRegisterTopbarNodeActions } from "../../dashboard/hooks/use-register-topbar-node-actions";
import { useRegisterTopbarNodeInfo } from "../../dashboard/hooks/use-register-topbar-node-info";
import { useReportLoadedNode } from "../../dashboard/hooks/use-report-loaded-node";
import type { NodeDetailProps } from "../../dashboard/node-detail-registry";
import type { SidePanelTabProps } from "../../dashboard/side-panel-registry";
import { useIsAnonymousVisitor } from "../../dashboard/visitor-context";
import { useRichNodeNavigationGuard } from "../hooks/use-rich-node-navigation-guard";
import { HtmlPreviewFrame } from "./html-preview-frame";
import {
  RichNodeNotFound,
  RichNodeReviewLink,
  richNodeActionClusterClass,
  richNodeSaveStatusLabel,
  useNodeContentSave,
  useServerDocumentSync,
} from "./rich-node-shell";

/** The sandboxed HTML preview frame; also Home's welcome card when the welcome page is HTML. */
export function HtmlPreviewSurface({
  allowScripts,
  fullscreenState,
  node,
  showToolbar = false,
  source,
}: {
  /** See `HtmlPreviewFrame`. */
  allowScripts?: boolean;
  fullscreenState: PreviewFullscreenState;
  node: NodeVO;
  showToolbar?: boolean;
  source: string;
}) {
  const messages = useCoreI18n();
  return (
    <FullscreenPreviewSurface
      aria-label={fmt(messages.richNodes.previewFrame, { name: node.name })}
      bodyClassName="bg-background p-0"
      data-html-fullscreen={fullscreenState.fullscreen ? "true" : "false"}
      data-html-preview=""
      exitLabel={messages.airapp.exitFullscreen}
      fullscreenState={fullscreenState}
      toolbar={
        showToolbar ? (
          <div className="flex min-h-11 items-center justify-between gap-2 border-border/60 border-b px-4 py-2">
            <span className="font-medium text-muted-foreground text-xs">
              {messages.richNodes.preview}
            </span>
            <PreviewFullscreenButton
              fullscreenState={fullscreenState}
              label={messages.airapp.enterFullscreen}
            />
          </div>
        ) : null
      }
    >
      <HtmlPreviewFrame
        allowScripts={allowScripts}
        source={source}
        title={fmt(messages.richNodes.previewFrame, { name: node.name })}
      />
    </FullscreenPreviewSurface>
  );
}

interface HtmlEditorProps {
  document: HtmlDocument;
  node: NodeVO;
  orpc: BusabaseQueryUtils;
  viewerPermissionLevel?: ApiKeyPermissionLevel;
}

function HtmlEditor({
  document: htmlDocument,
  node,
  orpc,
  viewerPermissionLevel,
}: HtmlEditorProps) {
  const messages = useCoreI18n();
  const isAnonymous = useIsAnonymousVisitor();
  const canPropose = hasApiKeyLevel(
    useNodePermissionLevel({ viewerPermissionLevel }),
    "changeRequest",
  );
  const [isEditing, setIsEditing] = useState(false);
  const [source, setSource] = useState(htmlDocument.source);
  const [baseline, setBaseline] = useState(htmlDocument.source);
  const [submittedSource, setSubmittedSource] = useState<string | null>(null);
  const [selectedTab, setSelectedTab] = useState("source");
  const fullscreenState = usePreviewFullscreen({ syncWithUrl: true });
  const { error, markDirty, reset, reviewRequestId, save, status } = useNodeContentSave(
    orpc,
    node,
    "html",
  );
  const dirty = isEditing && source !== baseline;
  const saving = status === "saving";
  const reviewing = status === "in_review" || status === "approved";

  // Reading always uses the published document. A background update may refresh
  // a clean editor, but cannot replace unsaved work or an unmerged proposal.
  useServerDocumentSync({
    apply: (document: HtmlDocument) => {
      setSource(document.source);
      setBaseline(document.source);
    },
    getLocalDocument: () => ({ version: 1 as const, source }),
    node,
    serverDocument: htmlDocument,
    status,
  });

  useEffect(() => {
    if (isEditing && submittedSource !== null && status === "saved" && source === submittedSource) {
      setIsEditing(false);
      setSubmittedSource(null);
    }
  }, [isEditing, source, status, submittedSource]);

  useRichNodeNavigationGuard({
    dirty,
    saving,
    fullscreen: fullscreenState.fullscreen,
    message: messages.richNodes.discardChanges,
  });

  const finishEditing = () => {
    if (saving || (dirty && !window.confirm(messages.richNodes.discardChanges))) return;
    setIsEditing(false);
    setSource(htmlDocument.source);
    setBaseline(htmlDocument.source);
    setSubmittedSource(null);
    reset();
  };
  const saveDraft = async () => {
    const submitted = source;
    if (await save({ version: 1, source: submitted })) {
      setBaseline(submitted);
      setSubmittedSource(submitted);
    }
  };
  const fullscreenButton = (
    <PreviewFullscreenButton
      fullscreenState={fullscreenState}
      label={messages.airapp.enterFullscreen}
    />
  );

  useRegisterTopbarNodeActions(
    isAnonymous ? null : (
      <div className={richNodeActionClusterClass} data-rich-node-actions="">
        {fullscreenButton}
        {isEditing ? (
          <>
            <Button disabled={saving} onClick={finishEditing} size="sm" variant="outline">
              {reviewing && !dirty ? messages.richNodes.returnToReading : messages.common.cancel}
            </Button>
            <Button
              disabled={saving || (!dirty && (!reviewRequestId || reviewing))}
              onClick={saveDraft}
              size="sm"
              title={messages.richNodes.save}
            >
              {saving ? messages.richNodes.saving : messages.richNodes.save}
            </Button>
          </>
        ) : canPropose ? (
          <Button
            onClick={() => {
              reset();
              setSource(htmlDocument.source);
              setBaseline(htmlDocument.source);
              setSubmittedSource(null);
              setSelectedTab("source");
              setIsEditing(true);
            }}
            size="sm"
            variant="outline"
          >
            {messages.common.edit}
          </Button>
        ) : null}
        {/* A phone has room for fullscreen, Cancel and Save only while editing;
            the secondary actions return once editing ends. */}
        <div className={isEditing ? "contents max-sm:hidden" : "contents"}>
          <NodeAgentPromptsButton
            orpc={orpc}
            nodeId={node.id}
            nodeName={node.name}
            nodeType="html"
          />
          <NodeCommentsButton nodeId={node.id} nodeName={node.name} orpc={orpc} />
          <NodePinButton
            payload={{ nodeId: node.id }}
            tabId={nodeSidePanelTabId("html", node.id)}
            tabType="html-preview"
            title={node.name}
          />
          <NodeActionsMenu
            nodeId={node.id}
            nodeName={node.name}
            nodeSlug={node.slug}
            nodeType="html"
            orpc={orpc}
          />
        </div>
      </div>
    ),
    true,
    isAnonymous ? fullscreenButton : null,
  );
  useRegisterTopbarNodeInfo({
    description: node.description,
    nodeId: node.id,
    nodeName: node.name,
    nodeSlug: node.slug,
    nodeType: "html",
    orpc,
  });

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background">
      <Tabs
        className="flex min-h-0 flex-1 flex-col"
        onValueChange={setSelectedTab}
        value={isEditing && !fullscreenState.fullscreen ? selectedTab : "preview"}
      >
        {isEditing ? (
          <header className="flex shrink-0 flex-wrap items-center gap-2 border-border/60 border-b px-4 py-2">
            <TabsList className={PREVIEW_DETAIL_TAB_LIST_CLASS}>
              <TabsTrigger className={PREVIEW_DETAIL_TAB_TRIGGER_CLASS} value="preview">
                <Eye className="size-3.5" />
                {messages.richNodes.preview}
              </TabsTrigger>
              <TabsTrigger className={PREVIEW_DETAIL_TAB_TRIGGER_CLASS} value="source">
                <FileCode2 className="size-3.5" />
                {messages.richNodes.source}
              </TabsTrigger>
            </TabsList>
            {error || dirty || saving || reviewRequestId ? (
              <span
                className={error ? "text-destructive text-xs" : "text-muted-foreground text-xs"}
                data-rich-node-save-status=""
                role={error ? "alert" : "status"}
              >
                {error ?? richNodeSaveStatusLabel(status, messages)}
              </span>
            ) : null}
            {reviewRequestId ? <RichNodeReviewLink requestId={reviewRequestId} /> : null}
          </header>
        ) : null}
        <TabsContent className="m-0 min-h-0 flex-1" value="preview">
          <HtmlPreviewSurface
            fullscreenState={fullscreenState}
            node={node}
            source={isEditing ? source : htmlDocument.source}
          />
        </TabsContent>
        {isEditing ? (
          <TabsContent className="m-0 min-h-0 flex-1" value="source">
            <textarea
              aria-label={messages.richNodes.htmlSource}
              className="h-full w-full resize-none border-0 bg-background p-4 font-mono text-foreground text-sm leading-6 outline-none"
              onChange={(event) => {
                setSource(event.target.value);
                markDirty();
              }}
              spellCheck={false}
              value={source}
            />
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}

interface HtmlDetailViewProps {
  orpc: BusabaseQueryUtils;
  slug: string | null;
  onNodeLoaded?: NodeDetailProps["onNodeLoaded"];
}

export function HtmlDetailView({ orpc, slug, onNodeLoaded }: HtmlDetailViewProps) {
  const messages = useCoreI18n();
  const detailQuery = useQuery({
    ...orpc.nodes.get.queryOptions({ input: { nodeId: slug ?? "", type: "html" } }),
    enabled: Boolean(slug),
  });
  const detail = asNodeDetail(detailQuery.isError ? undefined : detailQuery.data, "html");
  useReportLoadedNode(detail?.node, onNodeLoaded);

  if (!detail) {
    return detailQuery.isLoading ? (
      <NodeDetailSkeleton />
    ) : (
      <RichNodeNotFound type={messages.nodeDetail.html} />
    );
  }

  // Keyed by node id so switching between two HTML nodes — or this query
  // resolving after an initial render with no data yet — always mounts a
  // fresh editor seeded from that node's real document, instead of reusing
  // an instance whose `source` state was already seeded from a different
  // (or placeholder) document.
  return (
    <HtmlEditor
      document={detail.document}
      key={detail.node.id}
      node={detail.node}
      orpc={orpc}
      viewerPermissionLevel={detail.viewerPermissionLevel}
    />
  );
}

/** Read-only HTML preview kept mounted by the side-panel tab host. */
export function HtmlSidePanelPreview({ orpc, payload }: SidePanelTabProps) {
  const messages = useCoreI18n();
  const { nodeId } = payload as { nodeId: string };
  const fullscreenState = usePreviewFullscreen();
  const detailQuery = useQuery({
    ...orpc.nodes.get.queryOptions({ input: { nodeId, type: "html" } }),
    enabled: Boolean(nodeId),
  });
  const detail = asNodeDetail(detailQuery.isError ? undefined : detailQuery.data, "html");

  if (!detail) {
    return detailQuery.isLoading ? (
      <NodeDetailSkeleton />
    ) : (
      <RichNodeNotFound type={messages.nodeDetail.html} />
    );
  }

  return (
    <HtmlPreviewSurface
      fullscreenState={fullscreenState}
      node={detail.node}
      showToolbar
      source={detail.document.source}
    />
  );
}
