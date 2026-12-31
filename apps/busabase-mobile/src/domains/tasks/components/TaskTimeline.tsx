import type { TaskDetailVO } from "busabase-contract/domains/tasks/types";
import { formatMoment } from "busabase-core/dashboard/format";
import {
  describeTaskEvent,
  fill,
  taskEventWords,
} from "busabase-core/domains/tasks/utils/task-view";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { RichText } from "~/components/RichText";
import { useConnection } from "~/connection/connection-store";
import { useI18n } from "~/i18n";
import { spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useTaskCopy } from "../hooks/use-task-copy";
import { taskWebUrl } from "../utils/brief-markdown";

/** What people said and what happened, in the order it did. */
export function TaskTimeline({ task }: { task: TaskDetailVO }) {
  const { t } = useI18n();
  const tokens = useTokens();
  const { copy, locale, nameOf } = useTaskCopy();
  const { connection } = useConnection().state;
  const webUrl = connection ? taskWebUrl(connection, task.id) : null;
  const quiet = { color: tokens.mutedForeground };
  const now = new Date();
  const withVia = (name: string, via: string | null | undefined) =>
    via ? `${name} ${fill(t.recordView.via, { client: via })}` : name;

  // A note goes with what was done at the same moment, so that comes first.
  const entries: { at: string; id: string; node: ReactNode }[] = [
    ...task.history.flatMap((event) => {
      const who = `${withVia(nameOf(event.actor), event.via)}${event.via ? " " : ""}`;
      const text = describeTaskEvent(event, copy, nameOf, who, locale, now);
      const words = taskEventWords(event, copy);
      if (!text) return [];
      return {
        at: event.createdAt,
        id: event.id,
        node: (
          <>
            <Text style={[typography.small, quiet]}>
              {`${text} · ${formatMoment(event.createdAt, locale)}`}
            </Text>
            {!words ? null : event.action === "task.edited" ? (
              <Text style={[typography.small, { color: tokens.foreground }]}>{words}</Text>
            ) : (
              <RichText webUrl={webUrl}>{words}</RichText>
            )}
          </>
        ),
      };
    }),
    ...task.messages.map((comment) => ({
      at: comment.createdAt,
      id: comment.id,
      node: comment.deletedAt ? (
        <Text style={[typography.small, quiet]}>{t.recordView.deletedComment}</Text>
      ) : (
        <>
          <Text style={[typography.small, quiet]}>
            <Text style={[styles.author, { color: tokens.foreground }]}>
              {withVia(comment.author ? nameOf(comment.author) : comment.authorId, comment.via)}
            </Text>
            {` · ${formatMoment(comment.createdAt, locale)}`}
          </Text>
          <RichText mentions={comment.mentions} webUrl={webUrl}>
            {comment.body}
          </RichText>
        </>
      ),
    })),
  ].sort((left, right) => left.at.localeCompare(right.at));

  return entries.map(({ id, node }, index) => (
    <View
      key={id}
      style={[
        styles.entry,
        index < entries.length - 1 && {
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderColor: tokens.border,
        },
      ]}
    >
      {node}
    </View>
  ));
}

const styles = StyleSheet.create({
  author: { fontWeight: "500" },
  entry: { gap: 2, paddingHorizontal: 14, paddingVertical: spacing[2] + 2 },
});
