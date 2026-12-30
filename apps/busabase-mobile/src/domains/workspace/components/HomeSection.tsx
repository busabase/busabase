import { ChevronRight } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { mobile, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

/** One block of Home: what it is, the way to all of it, and its rows. */
export function HomeSection({
  actionAccessibilityLabel,
  actionLabel,
  children,
  onAction,
  title,
}: {
  actionAccessibilityLabel?: string;
  actionLabel?: string;
  children: ReactNode;
  onAction?: () => void;
  title: string;
}) {
  const tokens = useTokens();

  return (
    <View style={styles.homeSection}>
      <View style={styles.sectionHeader}>
        <Text
          numberOfLines={1}
          style={[typography.small, styles.sectionTitle, { color: tokens.mutedForeground }]}
        >
          {title}
        </Text>
        {actionLabel && onAction ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={actionAccessibilityLabel ?? actionLabel}
            hitSlop={mobile.hitSlop}
            style={({ pressed }) => [styles.sectionAction, { opacity: pressed ? 0.6 : 1 }]}
            onPress={onAction}
          >
            <Text
              style={[typography.small, styles.sectionActionLabel, { color: tokens.foreground }]}
            >
              {actionLabel}
            </Text>
            <ChevronRight size={14} color={tokens.mutedForeground} />
          </Pressable>
        ) : null}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  homeSection: { gap: spacing[2] },
  sectionHeader: {
    minHeight: 24,
    paddingHorizontal: spacing[1],
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing[3],
  },
  sectionTitle: { flex: 1, minWidth: 0, fontWeight: "500" },
  sectionAction: {
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing[1],
    paddingLeft: spacing[2],
  },
  sectionActionLabel: { fontWeight: "500" },
});
