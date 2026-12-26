import { getChoicePreset } from "busabase-core/base/choice-colors";
import { Check } from "lucide-react-native";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { NativeBottomSheet } from "~/components/native-screen";
import { useI18n } from "~/i18n";
import { mobile, radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import type { BoardColumn } from "../utils/board-columns";

interface KanbanMoveSheetProps {
  open: boolean;
  /** The card being moved. */
  title: string;
  columns: BoardColumn[];
  currentId: string | null;
  moving: boolean;
  error: string | null;
  onClose: () => void;
  onSelect: (column: BoardColumn) => void;
}

export function KanbanMoveSheet({
  open,
  title,
  columns,
  currentId,
  moving,
  error,
  onClose,
  onSelect,
}: KanbanMoveSheetProps) {
  const tokens = useTokens();
  const { t } = useI18n();
  return (
    <NativeBottomSheet
      visible={open}
      title={t.recordGroups.moveTitle}
      description={title}
      showCloseButton
      maxHeight="80%"
      onClose={onClose}
    >
      {error ? (
        <Text
          accessibilityLiveRegion="polite"
          style={[typography.small, styles.error, { color: tokens.destructive }]}
        >
          {error}
        </Text>
      ) : null}
      {moving ? <ActivityIndicator color={tokens.primary} style={styles.busy} /> : null}
      <ScrollView nestedScrollEnabled style={[styles.options, { borderColor: tokens.border }]}>
        {columns.map((column, index) => {
          const current = column.id === currentId;
          return (
            <Pressable
              key={column.id}
              accessibilityRole="radio"
              accessibilityState={{ selected: current, disabled: current || moving }}
              disabled={current || moving}
              style={({ pressed }) => [
                styles.option,
                index < columns.length - 1 ? { borderBottomWidth: StyleSheet.hairlineWidth } : null,
                {
                  backgroundColor: current ? tokens.primaryMuted : tokens.surface,
                  borderColor: tokens.border,
                  opacity: pressed || moving ? 0.6 : 1,
                },
              ]}
              onPress={() => onSelect(column)}
            >
              <View
                style={[
                  styles.dot,
                  { backgroundColor: getChoicePreset(column.color) ?? tokens.mutedForeground },
                ]}
              />
              <Text
                numberOfLines={1}
                style={[typography.body, styles.name, { color: tokens.foreground }]}
              >
                {column.name}
              </Text>
              {current ? <Check size={17} color={tokens.foreground} /> : null}
            </Pressable>
          );
        })}
      </ScrollView>
    </NativeBottomSheet>
  );
}

const styles = StyleSheet.create({
  error: { marginBottom: spacing[2] },
  busy: { marginBottom: spacing[2] },
  options: {
    maxHeight: 360,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
  },
  option: {
    minHeight: mobile.minTouchTarget,
    paddingHorizontal: spacing[3],
    flexDirection: "row",
    alignItems: "center",
    gap: spacing[3],
  },
  dot: { width: 10, height: 10, borderRadius: radius.full },
  name: { flex: 1, minWidth: 0 },
});
