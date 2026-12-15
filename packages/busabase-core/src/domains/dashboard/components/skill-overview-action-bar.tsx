"use client";

import { hasApiKeyLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { Button } from "kui/button";
import { cn } from "kui/utils";
import { ArrowRight, Plus, Sparkles } from "lucide-react";
import { useCoreI18n } from "../../../i18n";
import type { NodePrompt } from "../helpers/node-agent-prompts";
import { useNodeAgentPrompts } from "../hooks/use-node-agent-prompts";
import type { LoadedNode } from "../node-detail-registry";
import { useWorkspacePermissionLevel } from "./split-submit-button";

/** How many prompts the bar offers before "All prompts" takes over. */
const MAX_ACTIONS = 2;

/**
 * The prompts worth a button, best first: the skill's own custom prompts in the
 * order their author put them, then the built-in "Use this skill" so a skill
 * nobody has written prompts for still has one action.
 */
export const pickSkillOverviewActions = (scenarios: NodePrompt[]): NodePrompt[] => {
  const custom = scenarios.filter((prompt) => prompt.source === "custom-scenario");
  const run = scenarios.find((prompt) => prompt.key === "skill-run");
  return [...custom, ...(run ? [run] : [])].slice(0, MAX_ACTIONS);
};

/**
 * The bar pinned under a Skill's README. It owns no copy of any prompt: it reads
 * the node's Agent prompts — the same query the prompts tab uses — so editing,
 * reordering or deleting a prompt there is what changes these buttons. A README
 * that repeated "say this to your agent" would drift; this cannot.
 *
 * A click opens the prompts tab with that prompt selected rather than sending
 * it: blanks to fill, Copy vs Ask Agent, and the permission to ask all live
 * there, and the person sees the exact words before anything leaves.
 */
export function SkillOverviewActionBar({
  node,
  orpc,
  onOpen,
}: {
  node: LoadedNode;
  orpc: BusabaseQueryUtils;
  /** Switch to the prompts tab; `key` selects that prompt, omitted opens it as is. */
  onOpen: (key?: string) => void;
}) {
  const messages = useCoreI18n();
  const permissionLevel = useWorkspacePermissionLevel();
  const { scenarios, customPrompts, loading } = useNodeAgentPrompts({
    nodeId: node.id,
    nodeName: node.name,
    nodeType: "skill",
    orpc,
  });
  const actions = pickSkillOverviewActions(scenarios);
  const canAddPrompt = customPrompts.length === 0 && hasApiKeyLevel(permissionLevel, "write");

  return (
    <nav
      aria-label={messages.nodeDetail.skillActionsLabel}
      className="flex min-h-14 shrink-0 items-center gap-2 border-border/60 border-t bg-background/95 px-3 py-2.5 backdrop-blur md:px-4"
      data-testid="skill-overview-actions"
    >
      {loading ? null : (
        <>
          <Sparkles aria-hidden className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {actions.map((prompt, index) => (
              <Button
                className={cn("min-w-0 max-w-full", index > 0 && "hidden sm:inline-flex")}
                data-prompt-key={prompt.key}
                key={prompt.key}
                onClick={() => onOpen(prompt.key)}
                size="sm"
                title={prompt.label}
                variant={index === 0 ? "default" : "outline"}
              >
                <span className="truncate">{prompt.label}</span>
              </Button>
            ))}
            {canAddPrompt ? (
              <Button
                className="hidden text-muted-foreground md:inline-flex"
                onClick={() => onOpen()}
                size="sm"
                variant="ghost"
              >
                <Plus className="size-3.5" />
                {messages.nodeDetail.skillActionsAdd}
              </Button>
            ) : null}
          </div>
          <Button
            className="shrink-0 text-muted-foreground"
            onClick={() => onOpen()}
            size="sm"
            variant="ghost"
          >
            {messages.nodeDetail.skillActionsAll}
            <ArrowRight className="size-3.5" />
          </Button>
        </>
      )}
    </nav>
  );
}
