"use client";

// The two-part agent button of every toolbar: "Agent Prompts" opens the prompts dialog, the
// chevron copies the locator or goes straight to a connected agent. What it points at (a node,
// a record, a page) and which dialog it opens are the caller's.

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { AgentConnectionVO } from "busabase-contract/domains/agents/types";
import { Button } from "kui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import { Bot, ChevronDown, Loader2, MapPin, Sparkles } from "lucide-react";
import { type ReactNode, type RefObject, useContext, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useCoreI18n } from "../../../i18n";
import { AgentPanelHandoffContext } from "../agent-integration-context";
import {
  type AgentLocator,
  useCopyLocator,
  useLocatorShortcutLabel,
} from "../hooks/use-copy-locator";
import { useLocatorShortcut } from "../hooks/use-locator-shortcut";
import type { AgentIntegrationTarget } from "./agent-install-panel";
import { RecordToolbarButton, restoreToolbarFocus } from "./record-toolbar-button";
import { openAgentChatTab } from "./side-panel-sources";

/** A record preview's toolbar and its narrow-screen menu open the same dialog. */
export interface CompactAgentPromptsButton {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  menuRef?: RefObject<HTMLButtonElement | null>;
}

export function AgentPromptsSplitButton({
  testIdPrefix,
  open: dialogOpen,
  onOpenChange: setDialogOpen,
  locator,
  shortcutPriority,
  orpc,
  agentIntegration,
  compact,
  renderDialog,
}: {
  testIdPrefix: "node" | "page";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `null` while what it copies is still loading. */
  locator: AgentLocator | null;
  /** Owns the page's copy-locator shortcut at this rank; `null` when it is one of many on screen. */
  shortcutPriority: number | null;
  /** Lists the connected agents. Without it the chevron only copies. */
  orpc: BusabaseQueryUtils | null | undefined;
  /** For hosts outside `AgentIntegrationProvider`. */
  agentIntegration?: AgentIntegrationTarget;
  compact?: CompactAgentPromptsButton;
  renderDialog: (props: {
    headerActions?: ReactNode;
    onCloseAutoFocus?: (event: Event) => void;
  }) => ReactNode;
}) {
  const messages = useCoreI18n();
  const [, setLocation] = useLocation();
  const onPanelHandoff = useContext(AgentPanelHandoffContext);
  const compactTrigger = useRef<HTMLButtonElement>(null);
  const directChatTrigger = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const connectionsOptions = orpc?.agents.connections.list.queryOptions({
    input: { scope: "space" },
  });
  const connections = useQuery<AgentConnectionVO[]>({
    ...(connectionsOptions ?? {
      queryKey: ["agent-connections", "unavailable"],
      queryFn: async () => [],
    }),
    enabled: Boolean(orpc && menuOpen),
  });
  const agents = (connections.data ?? []).filter((agent) => agent.connected);
  // The primary path most people want: point the agent here, then type their
  // own request. Copies the opening without going through the dialog.
  const { copyLocator } = useCopyLocator(agentIntegration);
  const shortcutLabel = useLocatorShortcutLabel();
  const ownsShortcut = shortcutPriority !== null;
  useLocatorShortcut(
    ownsShortcut && locator ? () => void copyLocator(locator) : null,
    shortcutPriority ?? 0,
  );

  const actions = (
    <DropdownMenu onOpenChange={setMenuOpen} open={menuOpen}>
      <DropdownMenuTrigger asChild>
        {compact ? (
          <RecordToolbarButton
            label={messages.agentPrompts.askAgentDirectly}
            data-testid={`${testIdPrefix}-agent-actions-trigger`}
            ref={directChatTrigger}
          >
            <Bot aria-hidden />
          </RecordToolbarButton>
        ) : (
          <Button
            aria-label={messages.agentPrompts.askAgentOptions}
            className="h-8 w-7 rounded-l-none px-0 text-ai-strong shadow-none hover:bg-ai/17 hover:text-ai-strong data-[state=open]:bg-ai/17 dark:text-ai-soft dark:hover:text-ai-soft"
            data-testid={`${testIdPrefix}-agent-actions-trigger`}
            size="icon-sm"
            title={messages.agentPrompts.askAgentOptions}
            type="button"
            variant="ghost"
          >
            <ChevronDown aria-hidden="true" className="size-3.5" />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-h-80 w-56 overflow-y-auto"
        onCloseAutoFocus={(event) => restoreToolbarFocus(event, directChatTrigger.current)}
      >
        {!compact && (
          <DropdownMenuItem
            data-testid={`${testIdPrefix}-agent-copy-locator`}
            disabled={!locator}
            onSelect={() => {
              if (locator) void copyLocator(locator);
            }}
            title={messages.agentPrompts.locatorCardHint}
          >
            <MapPin aria-hidden="true" />
            <span className="flex-1">{messages.agentPrompts.copyLocator}</span>
            {ownsShortcut ? <DropdownMenuShortcut>{shortcutLabel}</DropdownMenuShortcut> : null}
          </DropdownMenuItem>
        )}
        {orpc ? (
          <>
            {!compact && <DropdownMenuSeparator />}
            {connections.isPending ? (
              <DropdownMenuItem disabled>
                <Loader2 className="animate-spin" />
                {messages.agentPrompts.askAgentLoading}
              </DropdownMenuItem>
            ) : connections.isError ? (
              <DropdownMenuItem onSelect={() => void connections.refetch()}>
                <Bot />
                {messages.agentPrompts.askAgentRetry}
              </DropdownMenuItem>
            ) : agents.length === 0 ? (
              <DropdownMenuItem onSelect={() => setLocation("/agents/new")}>
                <Bot />
                {messages.agentPrompts.noAgents}
              </DropdownMenuItem>
            ) : (
              <>
                <DropdownMenuLabel>{messages.agentPrompts.askAgentDirectly}</DropdownMenuLabel>
                {agents.map((agent) => (
                  <DropdownMenuItem
                    key={agent.slug}
                    onSelect={() => {
                      if (compact) setDialogOpen(false);
                      openAgentChatTab(agent.slug, agent.agentName, {
                        sessionId: agent.latest?.id,
                      });
                      onPanelHandoff?.();
                    }}
                  >
                    <Bot />
                    <span className="flex-1 truncate">{agent.agentName}</span>
                  </DropdownMenuItem>
                ))}
              </>
            )}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <>
      {compact ? (
        <RecordToolbarButton
          aria-expanded={dialogOpen}
          className="hidden text-ai-strong hover:text-ai-strong sm:inline-flex dark:text-ai-soft dark:hover:text-ai-soft"
          data-testid={`${testIdPrefix}-agent-prompts-button`}
          label={messages.agentPrompts.title}
          ref={compactTrigger}
          onClick={() => setDialogOpen(true)}
        >
          <Sparkles aria-hidden />
        </RecordToolbarButton>
      ) : (
        <div className="flex h-8 shrink-0 items-stretch rounded-md bg-ai/10 text-ai-strong dark:text-ai-soft">
          <Button
            aria-label={messages.agentPrompts.title}
            aria-expanded={dialogOpen}
            className="h-8 gap-1.5 rounded-r-none px-2.5 text-ai-strong shadow-none hover:bg-ai/17 hover:text-ai-strong data-[state=open]:bg-ai/17 dark:text-ai-soft dark:hover:text-ai-soft"
            data-testid={`${testIdPrefix}-agent-prompts-button`}
            data-state={dialogOpen ? "open" : "closed"}
            onClick={() => setDialogOpen(true)}
            size="sm"
            title={messages.agentPrompts.title}
            type="button"
            variant="ghost"
          >
            <Sparkles aria-hidden="true" className="size-3.5" />
            <span className="hidden sm:inline">{messages.agentPrompts.title}</span>
          </Button>
          <span aria-hidden="true" className="my-1.5 w-px shrink-0 bg-ai/20" />
          {actions}
        </div>
      )}
      {dialogOpen &&
        renderDialog({
          headerActions: compact && orpc ? actions : undefined,
          onCloseAutoFocus: compact
            ? (event) => {
                const trigger = compactTrigger.current;
                restoreToolbarFocus(
                  event,
                  trigger?.getClientRects().length ? trigger : compact.menuRef?.current,
                );
              }
            : undefined,
        })}
    </>
  );
}
