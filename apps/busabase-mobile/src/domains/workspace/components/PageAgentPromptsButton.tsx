import { useLocalSearchParams } from "expo-router";
import { Sparkles } from "lucide-react-native";
import { useMemo, useState } from "react";
import { Pressable } from "react-native";
import { useConnection } from "~/connection/connection-store";
import { useI18n } from "~/i18n";
import { mobile } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { buildScreenPrompts, promptHost, promptScreen } from "../utils/page-agent-prompts";
import { AgentPromptsSheet } from "./AgentPromptsSheet";

/**
 * What to ask an agent about this screen, in the corner of every screen that is not a node. A
 * node has the same behind its "•••" menu.
 */
export function PageAgentPromptsButton({ pathname }: { pathname: string }) {
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const { state } = useConnection();
  const { t, locale } = useI18n();
  const tokens = useTokens();
  const [open, setOpen] = useState(false);
  const connection = state.status === "connected" ? state.connection : null;
  const prompts = useMemo(() => {
    const screen = promptScreen(pathname, tab);
    const host = connection && promptHost(connection);
    return screen && host ? buildScreenPrompts(screen, host, locale) : null;
  }, [connection, locale, pathname, tab]);
  if (!prompts) return null;
  return (
    <>
      <Pressable
        accessibilityLabel={t.agentPrompts.title}
        accessibilityRole="button"
        hitSlop={mobile.hitSlop}
        onPress={() => setOpen(true)}
        testID="page-agent-prompts-button"
      >
        <Sparkles color={tokens.primary} size={22} />
      </Pressable>
      <AgentPromptsSheet {...prompts} onClose={() => setOpen(false)} visible={open} />
    </>
  );
}
