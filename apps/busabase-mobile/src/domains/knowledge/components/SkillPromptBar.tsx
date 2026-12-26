import type { NodePrompt } from "busabase-core/dashboard/node-agent-prompts";
import { Sparkles } from "lucide-react-native";
import { View } from "react-native";
import { NativeActionItem, NativeActionRow } from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { useI18n } from "~/i18n";
import { useTokens } from "~/theme/use-tokens";

/**
 * The Skill's common prompts, pinned above "New file" — the web overview's
 * action bar. A button opens the Agent prompts sheet with that prompt selected
 * rather than sending anything: the person reads the exact words and copies
 * them from there.
 */
export function SkillPromptBar({
  actions,
  onOpen,
}: {
  actions: NodePrompt[];
  onOpen: (key: string) => void;
}) {
  const tokens = useTokens();
  const { t } = useI18n();
  if (actions.length === 0) return null;

  return (
    <View accessibilityLabel={t.fileTreeView.actionsLabel} testID="skill-prompt-bar">
      <NativeActionRow>
        {actions.map((prompt, index) => (
          <NativeActionItem key={prompt.key}>
            <Button
              label={prompt.label}
              variant={index === 0 ? "primary" : "secondary"}
              leadingIcon={
                index === 0 ? <Sparkles size={16} color={tokens.primaryForeground} /> : undefined
              }
              fullWidth
              onPress={() => onOpen(prompt.key)}
            />
          </NativeActionItem>
        ))}
      </NativeActionRow>
    </View>
  );
}
