"use client";

// The agent entry point as a FIRST-CLASS split button, next to Pin and the
// "•••" menu on every node-detail header. Agent Prompts remains the default
// action; the chevron exposes the faster path into a connected Agent chat.
//
// Why it was promoted out of `NodeActionsMenu`: Busabase's premise is that you
// drive your knowledge base through your own agent, and for some node types
// (Form above all — its page is agent-authored HTML with no GUI builder) the
// prompt list is not a convenience, it is the primary way to change the thing.
// An entry point that costs a click into an unlabelled "•••" is one most people
// never find. It lives in exactly ONE place per toolbar: the dropdown item is
// gone, so this button and that menu can't drift apart.
//
// The sidebar row keeps its own menu item — a sidebar row has no toolbar to put
// a button in, and it opens the same dialog (see `dashboard-shell.tsx`'s
// `onOpenAgentPrompts`).

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { useState } from "react";
import type { NodePromptScope } from "../helpers/node-agent-prompts";
import { useNodeLocator } from "../hooks/use-copy-locator";
import {
  LOCATOR_SHORTCUT_PRIORITY_NODE,
  LOCATOR_SHORTCUT_PRIORITY_RECORD,
} from "../hooks/use-locator-shortcut";
import { useDashboardOrpc } from "../orpc-context";
import { useIsAnonymousVisitor } from "../visitor-context";
import {
  AgentPromptsSplitButton,
  type CompactAgentPromptsButton,
} from "./agent-prompts-split-button";
import { NodeAgentPromptsDialog } from "./node-agent-prompts-dialog";

export function NodeAgentPromptsButton({
  nodeId,
  nodeName,
  nodeType,
  scope,
  spaceId,
  spaceName,
  orpc,
  compact,
}: {
  compact?: CompactAgentPromptsButton;
  nodeId: string;
  nodeName: string;
  nodeType: string;
  /** Narrows the prompts to one column or one record. Omit for the whole node. */
  scope?: NodePromptScope;
  spaceId?: string;
  spaceName?: string;
  /**
   * Explicit query utils for hosts outside `DashboardOrpcProvider`. Scoped
   * callers may pass `null`; the dropdown and dialog handoff still use the
   * dashboard context, while the dialog gates custom-prompt reads by scope.
   */
  orpc: BusabaseQueryUtils | null;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = compact ? compact.open : localOpen;
  const onOpenChange = compact?.onOpenChange ?? setLocalOpen;
  // Connected-Agent actions are independent of whether node-level custom
  // prompts apply to this scope. Record toolbars therefore use the same
  // dashboard client as whole-node toolbars even though their dialog skips the
  // custom-prompt query.
  const orpcFromContext = useDashboardOrpc();
  // A public-link visitor has no agent to drive this workspace with, and every
  // prompt is phrased as an instruction to change it — same self-gate the other
  // action buttons in this domain use.
  const isAnon = useIsAnonymousVisitor();
  const locator = useNodeLocator({ nodeId, nodeName, nodeType, scope, spaceId, spaceName });
  if (isAnon) {
    return null;
  }
  return (
    <AgentPromptsSplitButton
      compact={compact}
      locator={locator}
      onOpenChange={onOpenChange}
      open={open}
      orpc={orpc ?? orpcFromContext}
      renderDialog={(dialog) => (
        <NodeAgentPromptsDialog
          {...dialog}
          orpc={orpc}
          nodeId={nodeId}
          nodeName={nodeName}
          nodeType={nodeType}
          onOpenChange={onOpenChange}
          open
          scope={scope}
          spaceId={spaceId}
          spaceName={spaceName}
        />
      )}
      // A column or cell button is one of many on screen, so it owns no shortcut.
      shortcutPriority={
        scope?.kind === "record"
          ? LOCATOR_SHORTCUT_PRIORITY_RECORD
          : !scope || scope.kind === "node"
            ? LOCATOR_SHORTCUT_PRIORITY_NODE
            : null
      }
      testIdPrefix="node"
    />
  );
}
