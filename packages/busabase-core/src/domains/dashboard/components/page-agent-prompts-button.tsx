"use client";

/**
 * The agent button of a page that is not one node: the home page, the inbox, the tasks, the
 * activity log. The same button in the same corner as a node's (`NodeAgentPromptsButton`), with
 * the page's own requests behind it.
 */

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { useMemo, useState } from "react";
import { useAgentIntegrationTarget } from "../agent-integration-context";
import type { AgentLocator } from "../hooks/use-copy-locator";
import { LOCATOR_SHORTCUT_PRIORITY_PAGE } from "../hooks/use-locator-shortcut";
import { usePagePrompts } from "../hooks/use-page-prompts";
import { useDashboardOrpc } from "../orpc-context";
import type { PromptPage } from "../page-prompts/catalog";
import { useIsAnonymousVisitor } from "../visitor-context";
import type { AgentIntegrationTarget } from "./agent-install-panel";
import { AgentPromptsDialog } from "./agent-prompts-dialog";
import { AgentPromptsSplitButton } from "./agent-prompts-split-button";

export interface PageAgentPromptsButtonProps {
  page: PromptPage;
  /** The page's path inside the space, without its search part. */
  path: string;
  /** The title of the one thing the page is about, once it is loaded. */
  title?: string;
  /** Both only for hosts outside the dashboard, whose context supplies them otherwise. */
  orpc?: BusabaseQueryUtils | null;
  agentIntegration?: AgentIntegrationTarget;
}

export function PageAgentPromptsButton(props: PageAgentPromptsButtonProps) {
  const fromContext = useAgentIntegrationTarget();
  const isAnon = useIsAnonymousVisitor();
  const agentIntegration = props.agentIntegration ?? fromContext;
  // Without an edition there is no address to hand out, and a page prompt is nothing without
  // one: unlike a node's, its text carries no id an agent could look up.
  if (isAnon || !agentIntegration?.edition) return null;
  return <PageAgentPrompts {...props} agentIntegration={agentIntegration} />;
}

function PageAgentPrompts({
  page,
  path,
  title,
  orpc: orpcProp,
  agentIntegration,
}: PageAgentPromptsButtonProps & { agentIntegration: AgentIntegrationTarget }) {
  const [open, setOpen] = useState(false);
  const orpcFromContext = useDashboardOrpc();
  const orpc = orpcProp ?? orpcFromContext;
  const { prompts, load } = usePagePrompts({
    page,
    path,
    title,
    spaceId: agentIntegration.targetSpaceId,
  });
  const locator = useMemo<AgentLocator | null>(
    () =>
      prompts && {
        target: prompts.target,
        guide: prompts.guide,
        exampleKind: "other",
        examples: prompts.examples,
      },
    [prompts],
  );
  return (
    <AgentPromptsSplitButton
      agentIntegration={agentIntegration}
      locator={locator}
      onOpenChange={(next) => {
        if (next) load();
        setOpen(next);
      }}
      open={open}
      orpc={orpc}
      renderDialog={(dialog) => (
        <AgentPromptsDialog
          {...dialog}
          agentIntegration={agentIntegration}
          askAgent={orpc ? { orpc, sessionScopeId: `page:${path}` } : null}
          capabilities={[]}
          description={prompts?.intro}
          loading={!prompts}
          locator={locator ?? undefined}
          onOpenChange={setOpen}
          open
          recents={{ kind: "page", page }}
          scenarios={prompts?.scenarios ?? []}
          subject={prompts?.subject}
        />
      )}
      shortcutPriority={LOCATOR_SHORTCUT_PRIORITY_PAGE}
      testIdPrefix="page"
    />
  );
}
