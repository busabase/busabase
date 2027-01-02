import type { CommentMentionVO } from "busabase-contract/types";
import { markInMarkdown, mayBeMarkdown } from "openlib/utils/markdown-preview";
import { useCallback } from "react";
import { Text } from "react-native";
import { IdentityLink } from "~/domains/people/components/PersonName";
import { briefMarkdown } from "~/domains/tasks/utils/brief-markdown";
import { useI18n } from "~/i18n";
import { type Tokens, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { MarkdownView, renderMarks } from "./MarkdownView";

interface Props {
  children: string;
  mentions?: readonly CommentMentionVO[];
  /** Where the same words are on the web, for the drawings that a phone cannot show. */
  webUrl?: string | null;
}

const styleOf = ({ type }: CommentMentionVO, tokens: Tokens) => ({
  color: type === "agent" ? tokens.ai.text : tokens.primary,
  fontWeight: "600" as const,
});

/**
 * What somebody wrote for others to read, as the web shows it: formatted when
 * it is Markdown, as it was typed when it is not. Mentions come from the
 * persisted spans, never from a regex over the text, so that web and phone show
 * the same ones for the same comment.
 */
export function RichText({ children, mentions = [], webUrl = null }: Props) {
  const tokens = useTokens();
  const { t } = useI18n();
  const renderMark = useCallback(
    (index: number) => {
      const mention = mentions[index];
      if (!mention) return null;
      const { label: name, targetId, type } = mention;
      return (
        <IdentityLink
          key={mention.id}
          style={styleOf(mention, tokens)}
          who={
            type === "agent"
              ? { agent: { name, slug: targetId } }
              : { person: { id: targetId, name } }
          }
        >
          {children.slice(mention.start, mention.end)}
        </IdentityLink>
      );
    },
    [children, mentions, tokens],
  );

  if (mayBeMarkdown(children)) {
    return (
      <MarkdownView renderMark={renderMark}>
        {briefMarkdown(markInMarkdown(children, mentions), webUrl, t.tasks)}
      </MarkdownView>
    );
  }
  return (
    <Text style={[typography.body, { color: tokens.foreground }]}>
      {renderMarks(markInMarkdown(children, mentions), renderMark)}
    </Text>
  );
}
