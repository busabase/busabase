import type { FileTreeReadmeFormat } from "busabase-core/filetree/readme-path";
import { useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { MarkdownView } from "~/components/MarkdownView";
import { HtmlFieldValue } from "~/domains/base/components/HtmlFieldValue";
import { useI18n } from "~/i18n";
import { radius, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

const COLLAPSED_HEIGHT = 320;

/**
 * A Skill's README above its files — the web's Overview tab. Markdown reads as
 * formatted text and folds when long, so the file list stays one scroll away;
 * an HTML README renders in the same no-script frame an `html` field uses.
 */
export function SkillOverview({
  format,
  content,
  loading,
  failed,
}: {
  format: FileTreeReadmeFormat;
  content: string | null;
  loading: boolean;
  failed: boolean;
}) {
  const tokens = useTokens();
  const { t } = useI18n();
  const [height, setHeight] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const collapsible = format === "markdown" && height > COLLAPSED_HEIGHT + 60;

  return (
    <View
      style={[styles.card, { borderColor: tokens.border, backgroundColor: tokens.card }]}
      testID="skill-overview"
    >
      <Text style={[typography.caption, { color: tokens.mutedForeground }]}>
        {t.fileTreeView.overview}
      </Text>
      {loading ? (
        <View style={styles.status}>
          <ActivityIndicator size="small" color={tokens.mutedForeground} />
          <Text style={[typography.small, { color: tokens.mutedForeground }]}>
            {t.fileTreeView.overviewLoading}
          </Text>
        </View>
      ) : null}
      {!loading && failed ? (
        <Text style={[typography.small, { color: tokens.mutedForeground }]}>
          {t.fileTreeView.overviewUnavailable}
        </Text>
      ) : null}
      {content && format === "html" ? <HtmlFieldValue html={content} /> : null}
      {content && format === "markdown" ? (
        <>
          <View
            style={
              collapsible && !expanded ? { maxHeight: COLLAPSED_HEIGHT, overflow: "hidden" } : null
            }
          >
            <View onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
              <MarkdownView>{content}</MarkdownView>
            </View>
          </View>
          {collapsible ? (
            <Text
              accessibilityRole="button"
              onPress={() => setExpanded((current) => !current)}
              style={[typography.small, { color: tokens.primary }]}
            >
              {expanded ? t.recordView.showLess : t.recordView.showMore}
            </Text>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 20,
    marginTop: 12,
    padding: 14,
    gap: 10,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  status: { flexDirection: "row", alignItems: "center", gap: 8 },
});
