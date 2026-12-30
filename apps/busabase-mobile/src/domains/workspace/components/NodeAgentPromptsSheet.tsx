import type { NodeVO } from "busabase-contract/types";
import { useMemo } from "react";
import { useI18n } from "~/i18n";
import { useNodeCustomPrompts } from "../hooks/use-node-custom-prompts";
import { buildNodeAgentPrompts } from "../utils/node-agent-prompts";
import { AgentPromptsSheet } from "./AgentPromptsSheet";

interface NodeAgentPromptsSheetProps {
  visible: boolean;
  node: NodeVO;
  /** Resolved from `auth.verify` by the caller; the prompts name it as the target. */
  spaceId?: string | null;
  spaceName?: string | null;
  /** The prompt to show selected when the sheet opens (a Skill's pinned button). */
  initialPromptKey?: string | null;
  onClose: () => void;
  onBack: () => void;
}

/** The prompts of one node, built from the node types both apps share. */
export function NodeAgentPromptsSheet({
  visible,
  node,
  spaceId,
  spaceName,
  initialPromptKey,
  onClose,
  onBack,
}: NodeAgentPromptsSheetProps) {
  const { t, locale } = useI18n();

  // Only while the sheet is open: these belong to one node, and a closed sheet
  // has no reason to hold a request for it.
  const customPrompts = useNodeCustomPrompts({ nodeId: node.id, enabled: visible });

  const { scenarios, capabilities } = useMemo(
    () =>
      buildNodeAgentPrompts(
        {
          nodeType: node.type,
          nodeName: node.name,
          nodeId: node.id,
          spaceId: spaceId ?? undefined,
          spaceName: spaceName ?? undefined,
          // Appended after the type's built-in scenarios by the shared builder,
          // so a product update never displaces what someone configured — and
          // an absent value renders exactly the built-ins, which is what this
          // sheet showed before.
          customPrompts,
        },
        locale,
      ),
    [node.type, node.name, node.id, spaceId, spaceName, locale, customPrompts],
  );

  return (
    <AgentPromptsSheet
      capabilities={capabilities}
      initialPromptKey={initialPromptKey}
      intro={t.agentPrompts.intro}
      onBack={onBack}
      onClose={onClose}
      scenarios={scenarios}
      subject={node.name}
      visible={visible}
    />
  );
}
