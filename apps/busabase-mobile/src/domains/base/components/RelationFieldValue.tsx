import { getRelationRecordIds } from "busabase-core/base/relation-record-ids";
import { getRecordTitle } from "busabase-core/dashboard/change-request";
import { router } from "expo-router";
import { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "~/i18n";
import { radius, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useLinkedRecordsFor } from "../hooks/use-linked-record-titles";

/**
 * A `relation` cell as the linked records' titles — the same chips the web grid
 * shows — instead of their raw `rec_…` ids. On the record screen a chip opens
 * the linked record; in dense cells (`interactive=false`) it is plain text so the
 * row stays one tap target.
 */
export function RelationFieldValue({
  value,
  interactive = true,
}: {
  value: unknown;
  interactive?: boolean;
}) {
  const tokens = useTokens();
  const { t } = useI18n();
  const ids = useMemo(() => getRelationRecordIds(value), [value]);
  const { byId, isPending } = useLinkedRecordsFor(ids);

  if (ids.length === 0) {
    return <Text style={[typography.body, { color: tokens.mutedForeground }]}>—</Text>;
  }

  const labelFor = (id: string) => {
    const record = byId.get(id);
    if (record) return getRecordTitle(record);
    return isPending ? "…" : t.recordView.linkedRecordUnavailable;
  };

  if (!interactive) {
    return (
      <Text numberOfLines={1} style={[typography.body, { color: tokens.foreground }]}>
        {ids.map(labelFor).join(", ")}
      </Text>
    );
  }

  return (
    <View style={styles.chips}>
      {ids.map((id) => {
        const record = byId.get(id);
        const label = labelFor(id);
        const chipStyle = [
          styles.chip,
          { backgroundColor: tokens.card, borderColor: tokens.border },
          record ? null : styles.unavailable,
        ];
        if (!record) {
          return (
            <View key={id} style={chipStyle}>
              <Text numberOfLines={1} style={[typography.small, { color: tokens.mutedForeground }]}>
                {label}
              </Text>
            </View>
          );
        }
        return (
          <Pressable
            key={id}
            accessibilityRole="link"
            accessibilityLabel={label}
            onPress={() => router.push({ pathname: "/records/[id]", params: { id } })}
            style={({ pressed }) => [...chipStyle, pressed ? { opacity: 0.6 } : null]}
          >
            <Text numberOfLines={1} style={[typography.small, { color: tokens.primary }]}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: "100%",
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  unavailable: { borderStyle: "dashed" },
});
