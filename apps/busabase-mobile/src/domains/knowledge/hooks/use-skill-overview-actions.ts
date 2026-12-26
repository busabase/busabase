import type { NodeVO } from "busabase-contract/types";
import { pickSkillOverviewActions } from "busabase-core/dashboard/skill-overview-actions";
import { useMemo } from "react";
import { useNodeCustomPrompts } from "~/domains/workspace/hooks/use-node-custom-prompts";
import { buildNodeAgentPrompts } from "~/domains/workspace/utils/node-agent-prompts";
import { useI18n } from "~/i18n";

/**
 * The prompts a Skill pins at the bottom of its screen — the web overview's
 * action bar (`pickSkillOverviewActions`): the skill's own prompts first, then
 * the built-in "Use this skill". Built from the same prompt list the Agent
 * prompts sheet shows, so a button always opens a prompt that is in it.
 */
export function useSkillOverviewActions({
  node,
  spaceId,
  spaceName,
}: {
  node: NodeVO | null;
  spaceId?: string | null;
  spaceName?: string | null;
}) {
  const { locale } = useI18n();
  const customPrompts = useNodeCustomPrompts({ nodeId: node?.id ?? "", enabled: !!node });

  return useMemo(() => {
    if (!node) return [];
    const { scenarios } = buildNodeAgentPrompts(
      {
        nodeType: node.type,
        nodeName: node.name,
        nodeId: node.id,
        spaceId: spaceId ?? undefined,
        spaceName: spaceName ?? undefined,
        customPrompts,
      },
      locale,
    );
    return pickSkillOverviewActions(scenarios);
  }, [node, spaceId, spaceName, customPrompts, locale]);
}
