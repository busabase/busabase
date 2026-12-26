import type { BaseFieldVO, ViewConfigVO } from "busabase-contract/types";
import { Check, ChevronDown, Search, X } from "lucide-react-native";
import { iStringParse } from "openlib/i18n/i-string";
import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { NativeBottomSheet } from "~/components/native-screen";
import { useI18n } from "~/i18n";
import { mobile, radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import type { BaseDetailController } from "../hooks/use-base-detail-controller";
import { recordFindFieldChoices } from "../utils/record-find-fields";

interface Props {
  find: BaseDetailController["find"];
  finding: boolean;
  fields: readonly BaseFieldVO[];
  viewConfig?: ViewConfigVO | null;
}

/**
 * Find inside the open view, as on the web: by default it searches the fields
 * the view shows; the field button narrows it to one field, hidden ones too.
 * The server searches before it counts and pages, so the count is the matches.
 */
export function RecordFindBar({ find, finding, fields, viewConfig }: Props) {
  const tokens = useTokens();
  const { t } = useI18n();
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const choices = useMemo(() => recordFindFieldChoices(fields, viewConfig), [fields, viewConfig]);
  const chosen = choices.find((choice) => choice.field.id === find.fieldId)?.field;
  const chosenName = chosen ? iStringParse(chosen.name) : t.recordFind.visibleFields;
  const pick = (fieldId: string) => {
    find.setFieldId(fieldId);
    setFieldsOpen(false);
  };

  return (
    <View style={styles.wrap}>
      <View style={[styles.box, { backgroundColor: tokens.surface, borderColor: tokens.border }]}>
        <Search size={17} color={tokens.mutedForeground} />
        <TextInput
          accessibilityLabel={t.recordFind.label}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={500}
          placeholder={t.recordFind.placeholder}
          placeholderTextColor={tokens.mutedForeground}
          returnKeyType="search"
          style={[typography.body, styles.input, { color: tokens.foreground }]}
          value={find.query}
          onChangeText={find.setQuery}
        />
        {finding ? (
          <ActivityIndicator accessibilityLabel={t.recordFind.searching} size="small" />
        ) : find.query ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t.recordFind.clear}
            hitSlop={mobile.hitSlop}
            onPress={find.clear}
          >
            <X size={17} color={tokens.mutedForeground} />
          </Pressable>
        ) : null}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t.recordFind.field}: ${chosenName}`}
        hitSlop={mobile.hitSlop}
        style={({ pressed }) => [styles.scope, { opacity: pressed ? 0.72 : 1 }]}
        onPress={() => setFieldsOpen(true)}
      >
        <Text numberOfLines={1} style={[typography.small, { color: tokens.mutedForeground }]}>
          {t.recordFind.inField}
          <Text style={{ color: tokens.foreground }}>{chosenName}</Text>
        </Text>
        <ChevronDown size={14} color={tokens.mutedForeground} />
      </Pressable>

      <NativeBottomSheet
        visible={fieldsOpen}
        title={t.recordFind.field}
        description={t.recordFind.hiddenHint}
        showCloseButton
        maxHeight="80%"
        onClose={() => setFieldsOpen(false)}
      >
        <ScrollView nestedScrollEnabled style={[styles.options, { borderColor: tokens.border }]}>
          {[
            { id: "", name: t.recordFind.visibleFields, hidden: false },
            ...choices.map((c) => ({
              id: c.field.id,
              name: iStringParse(c.field.name),
              hidden: c.hidden,
            })),
          ].map((option, index, all) => {
            const selected = option.id === (chosen ? find.fieldId : "");
            return (
              <Pressable
                key={option.id || "visible"}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                style={({ pressed }) => [
                  styles.option,
                  index < all.length - 1 ? { borderBottomWidth: StyleSheet.hairlineWidth } : null,
                  {
                    backgroundColor: selected ? tokens.primaryMuted : tokens.surface,
                    borderColor: tokens.border,
                    opacity: pressed ? 0.72 : 1,
                  },
                ]}
                onPress={() => pick(option.id)}
              >
                <View style={styles.optionText}>
                  <Text numberOfLines={1} style={[typography.body, { color: tokens.foreground }]}>
                    {option.name}
                  </Text>
                  {option.hidden ? (
                    <Text style={[typography.caption, { color: tokens.mutedForeground }]}>
                      {t.recordFind.hidden}
                    </Text>
                  ) : null}
                </View>
                {selected ? <Check size={17} color={tokens.foreground} /> : null}
              </Pressable>
            );
          })}
        </ScrollView>
      </NativeBottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing[1], marginHorizontal: spacing[5] },
  box: {
    alignItems: "center",
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: spacing[2],
    minHeight: 44,
    paddingHorizontal: spacing[3],
  },
  input: { flex: 1, paddingVertical: spacing[2] },
  scope: {
    alignItems: "center",
    alignSelf: "flex-start",
    flexDirection: "row",
    gap: 4,
    paddingVertical: 2,
  },
  options: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth },
  option: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing[3],
    minHeight: 48,
    paddingHorizontal: spacing[4],
    paddingVertical: spacing[2],
  },
  optionText: { flex: 1, gap: 2 },
});
