import { type Href, useRouter } from "expo-router";
import { ArrowLeft } from "lucide-react-native";
import { Pressable } from "react-native";
import { useI18n } from "~/i18n";
import { mobile } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

/** Back to where somebody came from, or to `otherwise` when a link brought them here. */
export function BackButton({ otherwise }: { otherwise: Href }) {
  const router = useRouter();
  const tokens = useTokens();
  const { t } = useI18n();
  return (
    <Pressable
      accessibilityLabel={t.recordView.goBack}
      accessibilityRole="button"
      hitSlop={mobile.hitSlop}
      onPress={() => (router.canGoBack() ? router.back() : router.replace(otherwise))}
    >
      <ArrowLeft color={tokens.foreground} size={22} />
    </Pressable>
  );
}
