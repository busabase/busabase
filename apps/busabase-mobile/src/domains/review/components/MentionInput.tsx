import type { CommentMentionVO } from "busabase-contract/types";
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
  placeholder: string;
}

/** A text box, and below it whoever the `@` being typed could mean. */
export function MentionInput({ draft, label, placeholder }: MentionInputProps) {
  const tokens = useTokens();
  const { t } = useI18n();
  const { suggestions } = draft;
  return (
    <>
      <TextInput
        accessibilityLabel={label}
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
          {suggestions.length === 0 ? (
            <Text style={[typography.small, styles.pickerEmpty, { color: tokens.mutedForeground }]}>
              {draft.isLoadingSuggestions
                ? t.recordView.loadingAgents
                : t.recordView.noMatchingMentions}
            </Text>
          ) : (
            suggestions.map((candidate) => (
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
            ))
          )}
        </View>
      ) : null}
    </>
  );
}

interface MentionedTextProps {
  body: string;
  mentions: readonly CommentMentionVO[];
}

/**
 * Render chips from the persisted spans, never from a regex over the text.
 *
 * Web and mobile must produce the same chips for the same comment; they can only
 * do that by reading the same structured spans instead of each re-deriving
 * targets from prose with their own copy of a pattern (which is exactly what the
 * two `@ai` regexes that used to live in this file were).
 */
export function MentionedText({ body, mentions }: MentionedTextProps) {
  const tokens = useTokens();
  const ordered = [...mentions].sort((a, b) => a.start - b.start);
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (const mention of ordered) {
    if (mention.start < cursor || mention.end > body.length) continue;
    if (mention.start > cursor) parts.push(body.slice(cursor, mention.start));
    parts.push(
      <Text
        key={mention.id}
        style={{
          color: mention.type === "agent" ? tokens.ai.text : tokens.primary,
          fontWeight: "600",
        }}
      >
        {body.slice(mention.start, mention.end)}
      </Text>,
    );
    cursor = mention.end;
  }
  if (cursor < body.length) parts.push(body.slice(cursor));
  return <Text style={[typography.body, { color: tokens.foreground }]}>{parts}</Text>;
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
