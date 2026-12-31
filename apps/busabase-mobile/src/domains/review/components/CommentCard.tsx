import type { DiscussionVO, UserRefVO } from "busabase-contract/types";
import { formatUserRefLabel } from "busabase-core/dashboard/format";
import { coreMessagesEn } from "busabase-core/i18n/messages";
import { dashboardZhCN } from "busabase-core/i18n/zh-CN";
import { MessageCircle } from "lucide-react-native";
import { markdownOneLine } from "openlib/utils/markdown-preview";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "~/i18n";
import { formatListTime } from "~/lib/format";
import { mobile, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

interface Props {
  author: UserRefVO | null;
  authorId: string;
  at: string;
  body: string;
  /** What it was said about. */
  place: string | null;
  isUnread?: boolean;
  /** The latest thing said to it, and how many there are. */
  answer?: DiscussionVO["last"];
  replies?: number;
  chip?: string | null;
  /**
   * Null when this app has no screen for it. The row still renders, as plain text
   * rather than as something that looks tappable and is not: dropping it would be the
   * single case where being mentioned never reaches the person it was aimed at.
   */
  onPress: (() => void) | null;
  last?: boolean;
}

/** What somebody said and where, and the latest answer to it. Mirrors the web page's row. */
export function CommentCard({
  answer,
  at,
  author,
  authorId,
  body,
  chip,
  isUnread = false,
  last,
  onPress,
  place,
  replies = 0,
}: Props) {
  const tokens = useTokens();
  const { locale } = useI18n();
  const messages = locale === "zh-CN" ? dashboardZhCN : coreMessagesEn;
  const name = formatUserRefLabel(author, authorId, messages);
  const quiet = { color: tokens.mutedForeground };

  const content = (
    <>
      <View style={styles.titleRow}>
        {isUnread ? <View style={[styles.unreadDot, { backgroundColor: tokens.primary }]} /> : null}
        <Text numberOfLines={1} style={[typography.small, styles.titleText, quiet]}>
          <Text style={[typography.bodyEm, { color: tokens.foreground }]}>{name}</Text>
          {place ? ` · ${place}` : null}
        </Text>
        {chip ? <Text style={[typography.caption, quiet]}>{chip}</Text> : null}
        {replies > 0 ? (
          <View style={styles.replies}>
            <MessageCircle color={tokens.mutedForeground} size={12} />
            <Text style={[typography.caption, quiet]}>{replies}</Text>
          </View>
        ) : null}
        <Text style={[typography.caption, quiet]}>{formatListTime(at, locale)}</Text>
      </View>
      <Text numberOfLines={2} style={[typography.body, { color: tokens.foreground }]}>
        {markdownOneLine(body)}
      </Text>
      {answer ? (
        <Text numberOfLines={1} style={[typography.small, quiet]}>
          {formatUserRefLabel(answer.author, answer.authorId, messages)}:{" "}
          {markdownOneLine(answer.body)}
        </Text>
      ) : null}
    </>
  );

  const rowStyle = [
    styles.row,
    !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: tokens.border },
  ];
  const label = `${name}: ${markdownOneLine(body)}`;

  if (!onPress) {
    return (
      <View accessibilityLabel={label} style={rowStyle}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      hitSlop={mobile.hitSlop}
      onPress={onPress}
      style={({ pressed }) => [...rowStyle, { opacity: pressed ? 0.72 : 1 }]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  replies: { alignItems: "center", flexDirection: "row", gap: spacing[1] },
  row: { gap: spacing[1], minHeight: 52, paddingHorizontal: 14, paddingVertical: 9 },
  titleRow: { alignItems: "center", flexDirection: "row", gap: spacing[2] },
  titleText: { flex: 1, minWidth: 0 },
  unreadDot: { borderRadius: 999, height: 8, width: 8 },
});
