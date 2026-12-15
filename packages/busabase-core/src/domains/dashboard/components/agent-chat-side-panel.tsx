import { lazy, Suspense } from "react";
import { registerSidePanelTab, type SidePanelTabProps } from "../side-panel-registry";
import { AGENT_CHAT_TAB_TYPE } from "./side-panel-sources";
import { NodeDetailSkeleton } from "./skeletons";

// The agent chat lives in a chunk that loads on first use (it brings Streamdown and KaTeX).
// Its side-panel tab has to be registered before that, at workbench load: a tab can be opened
// from a node's "ask agent" split action, or restored from storage, without the agent page
// ever having been visited, and an unregistered tab type renders a blank panel.
const AgentChatSidePanelTab = lazy(async () => ({
  default: (await import("../../agents/components/agent-detail-view")).AgentChatSidePanelTab,
}));

function DeferredAgentChatSidePanelTab(props: SidePanelTabProps) {
  return (
    <Suspense fallback={<NodeDetailSkeleton variant="doc" />}>
      <AgentChatSidePanelTab {...props} />
    </Suspense>
  );
}

registerSidePanelTab(AGENT_CHAT_TAB_TYPE, DeferredAgentChatSidePanelTab);
