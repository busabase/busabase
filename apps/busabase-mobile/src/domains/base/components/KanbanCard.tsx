import type { BaseFieldVO, RecordVO } from "busabase-contract/types";
import { getRecordTitle } from "busabase-core/dashboard/change-request";
import { ArrowRightLeft } from "lucide-react-native";
import { iStringParse } from "openlib/i18n/i-string";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { fmt, useI18n } from "~/i18n";
import { radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { hasCardValue } from "../utils/board-columns";
import { FieldValue } from "./FieldValue";

interface KanbanCardProps {
  record: RecordVO;
  fields: BaseFieldVO[];
  coverUrl: string | null;
  coverFit: "cover" | "contain";
  showFieldLabels: boolean;
  onMove: () => void;
  onOpen: () => void;
}

/**
 * One card on a board. Tapping it opens the record; the arrows move it to
 * another column. A phone has no room to drag a card across columns that are
 * mostly off screen, so the move is a button and a list instead.
 */
export function KanbanCard({
  record,
  fields,
  coverUrl,
  coverFit,
  showFieldLabels,
  onMove,
  onOpen,
}: KanbanCardProps) {
  const tokens = useTokens();
  const { t } = useI18n();
  const title = getRecordTitle(record);
  return (
    <View style={[styles.card, { backgroundColor: tokens.card, borderColor: tokens.border }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        style={({ pressed }) => [styles.content, { opacity: pressed ? 0.72 : 1 }]}
        onPress={onOpen}
      >
        {coverUrl ? (
          <Image
            source={{ uri: coverUrl }}
            resizeMode={coverFit}
            style={[styles.cover, { backgroundColor: tokens.muted }]}
          />
        ) : null}
        <Text
          numberOfLines={2}
          style={[typography.bodyEm, styles.title, { color: tokens.foreground }]}
        >
          {title}
        </Text>
        {fields
          .filter((field) => hasCardValue(field, record.headCommit.payload[field.slug]))
          .map((field) => (
            <View key={field.id} style={styles.field}>
              {showFieldLabels ? (
                <Text
                  numberOfLines={1}
                  style={[typography.caption, { color: tokens.mutedForeground }]}
                >
                  {iStringParse(field.name)}
                </Text>
              ) : null}
              <FieldValue
                field={field}
                fieldUsers={record.fieldUsers}
                computed={record.computedFields?.[field.slug]}
                value={record.headCommit.payload[field.slug]}
                interactive={false}
              />
            </View>
          ))}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={fmt(t.recordGroups.moveCard, { record: title })}
        style={({ pressed }) => [
          styles.move,
          { backgroundColor: tokens.primaryMuted, opacity: pressed ? 0.6 : 1 },
        ]}
        onPress={onMove}
      >
        <ArrowRightLeft size={16} color={tokens.foreground} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.lg, overflow: "hidden" },
  content: { padding: spacing[3], gap: spacing[2] },
  cover: { width: "100%", aspectRatio: 3 / 2, borderRadius: radius.md },
  // Clear of the move button, which sits over the card's top right corner.
  title: { paddingRight: 40 },
  field: { gap: 2 },
  move: {
    position: "absolute",
    top: 0,
    right: 0,
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderBottomLeftRadius: radius.lg,
  },
});
