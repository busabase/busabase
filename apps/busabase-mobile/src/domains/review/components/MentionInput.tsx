import { Bot, UserRound } from "lucide-react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { TextInput } from "~/components/ui/TextInput";
import { useI18n } from "~/i18n";
import { radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import type { MentionDraft } from "../hooks/use-mention-draft";

interface MentionInputProps {
  draft: MentionDraft;
  label: string;
  /** Show the label above the box, where the title does not say it already. */
  showLabel?: boolean;
  placeholder: string;
}

/** A text box, and below it whoever the `@` being typed could mean. */
export function MentionInput({ draft, label, placeholder, showLabel }: MentionInputProps) {
  const tokens = useTokens();
  const { t } = useI18n();
  const { suggestions } = draft;
  return (
    <>
      <TextInput
        accessibilityLabel={label}
        label={showLabel ? label : undefined}
        value={draft.body}
        multiline
        style={styles.input}
        textAlignVertical="top"
        placeholder={placeholder}
        onChangeText={draft.change}
        onSelectionChange={(event) => draft.setCaret(event.nativeEvent.selection.end)}
      />
      {suggestions ? (
        <View style={[styles.picker, { borderColor: tokens.border, backgroundColor: tokens.card }]}>
          {/* Also above the people: they are not everybody there is until the agents are in. */}
          {draft.isLoadingSuggestions || suggestions.length === 0 ? (
            <Text style={[typography.small, styles.pickerEmpty, { color: tokens.mutedForeground }]}>
              {draft.isLoadingSuggestions
                ? t.recordView.loadingAgents
                : t.recordView.noMatchingMentions}
            </Text>
          ) : null}
          {suggestions.map((candidate) => (
            <Pressable
              accessibilityRole="button"
              key={`${candidate.type}:${candidate.id}`}
              onPress={() => draft.pick(candidate)}
              style={styles.pickerRow}
            >
              {candidate.type === "agent" ? (
                <Bot size={16} color={tokens.ai.text} />
              ) : (
                <UserRound size={16} color={tokens.mutedForeground} />
              )}
              <Text style={[typography.body, styles.pickerLabel, { color: tokens.foreground }]}>
                {candidate.label}
              </Text>
              {candidate.hint ? (
                <Text style={[typography.small, { color: tokens.mutedForeground }]}>
                  {candidate.hint}
                </Text>
              ) : null}
            </Pressable>
          ))}
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  input: { minHeight: 80, paddingTop: 12 },
  picker: {
    marginTop: spacing[2],
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    overflow: "hidden",
  },
  pickerEmpty: { paddingHorizontal: spacing[3], paddingVertical: spacing[2] },
  pickerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
  },
  pickerLabel: { flex: 1 },
});
