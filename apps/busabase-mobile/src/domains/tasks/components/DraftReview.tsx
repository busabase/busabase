import { skipToken, useQuery } from "@tanstack/react-query";
import type { ChangeRequestTaskVO, ChangeRequestVO } from "busabase-contract/types";
import {
  getOperationLabel,
  getOperationMessage,
  getOperationSubject,
} from "busabase-core/dashboard/change-request";
import { describeYes, fill } from "busabase-core/domains/tasks/utils/task-view";
import { coreMessagesEn } from "busabase-core/i18n/messages";
import { dashboardZhCN } from "busabase-core/i18n/zh-CN";
import { useRouter } from "expo-router";
import { ListTodo } from "lucide-react-native";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import {
  NativeActionBar,
  NativeInlineError,
  NativeRow,
  NativeSection,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { ChangesPreview, isRemoval } from "~/domains/review/components/ChangesPreview";
import { useI18n } from "~/i18n";
import { spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useHeldDraftIds, useShownDraftsVersion } from "../hooks/use-held-drafts";
import { useTaskCopy } from "../hooks/use-task-copy";
import { useMarkTaskSeen, useTask, useTaskActions } from "../hooks/use-tasks";
import { TaskNote } from "./TaskParts";

/**
 * Above a change that was prepared for a task: whose OK it needs and what that
 * does. Nothing for one that is not held for anybody.
 */
export function DraftReviewSection({
  changeRequest,
  task,
}: {
  changeRequest: ChangeRequestVO;
  task: ChangeRequestTaskVO;
}) {
  const tokens = useTokens();
  const router = useRouter();
  const { copy, nameOf } = useTaskCopy();
  const query = useTask(task.heldForYou && task.id ? task.id : "");
  useMarkTaskSeen(query.data);
  const newWords = query.data?.newWords;
  const explanation = !task.heldFor
    ? null
    : !task.heldForYou
      ? fill(copy.onlyTheySay, { name: nameOf(task.heldFor) })
      : describeYes(query.data?.drafts ?? [], changeRequest.status, copy).explanation;
  const { id, title } = task;
  if (!explanation && !(id && title)) return null;

  return (
    <NativeSection title={task.heldForYou ? copy.yourOk : undefined}>
      {explanation || newWords ? (
        <View style={styles.words}>
          {explanation ? (
            <Text style={[typography.body, { color: tokens.foreground }]}>{explanation}</Text>
          ) : null}
          {newWords ? (
            <TaskNote intro={fill(copy.saidAfterDraft, { name: nameOf(newWords.author) })}>
              {newWords.text}
            </TaskNote>
          ) : null}
        </View>
      ) : null}
      {id && title ? (
        <NativeRow
          last
          leading={<ListTodo color={tokens.mutedForeground} size={18} />}
          onPress={() => router.push({ pathname: "/tasks/[id]", params: { id } })}
          subtitle={copy.openTask}
          title={title}
        />
      ) : null}
    </NativeSection>
  );
}

/** The changes themselves. Whoever has to say yes should not have to look for them. */
export function DraftChangesSection({ changeRequest }: { changeRequest: ChangeRequestVO }) {
  const { t } = useI18n();
  const ids = useHeldDraftIds(changeRequest);
  return (
    <NativeSection title={t.tasks.whatChanges}>
      {ids.map((id) =>
        id === changeRequest.id ? (
          <DraftChanges changeRequest={changeRequest} key={id} />
        ) : (
          <OtherDraft changeRequestId={id} key={id} />
        ),
      )}
    </NativeSection>
  );
}

function OtherDraft({ changeRequestId }: { changeRequestId: string }) {
  const buda = useBusabaseOrpc();
  const query = useQuery(
    buda
      ? buda.orpc.changeRequests.get.queryOptions({ input: { changeRequestId } })
      : { queryKey: ["no-connection", "change-request", changeRequestId], queryFn: skipToken },
  );
  const changeRequest = query.data as ChangeRequestVO | undefined;
  if (changeRequest) return <DraftChanges changeRequest={changeRequest} />;
  return query.error ? (
    <NativeInlineError message={query.error.message} onReset={() => void query.refetch()} />
  ) : (
    <ActivityIndicator style={styles.words} />
  );
}

function DraftChanges({ changeRequest }: { changeRequest: ChangeRequestVO }) {
  const tokens = useTokens();
  const { locale } = useI18n();
  const messages = locale === "zh-CN" ? dashboardZhCN : coreMessagesEn;
  const { base, node } = changeRequest;
  const operations = [...changeRequest.operations].sort((a, b) => a.position - b.position);
  return operations.map((operation) => {
    const message = getOperationMessage(operation);
    const heading = [
      getOperationLabel(operation, messages),
      getOperationSubject(operation, base, messages, node),
    ];
    return (
      <View key={operation.id} style={styles.words}>
        <Text
          style={[
            typography.bodyEm,
            { color: isRemoval(operation) ? tokens.rejected.text : tokens.foreground },
          ]}
        >
          {heading.filter(Boolean).join(" · ")}
        </Text>
        {message ? (
          <Text style={[typography.body, { color: tokens.mutedForeground }]}>{message}</Text>
        ) : null}
        <ChangesPreview changeRequest={changeRequest} operation={operation} />
      </View>
    );
  });
}

/** Look, then one yes: the change takes effect and the task is done with it. */
export function YourOkBar({
  changeRequest,
  onDifferent,
  taskId,
}: {
  changeRequest: ChangeRequestVO;
  onDifferent: () => void;
  taskId: string;
}) {
  const router = useRouter();
  const { copy, whyFailed } = useTaskCopy();
  const { approve } = useTaskActions();
  const { data: task, error, refetch } = useTask(taskId);
  const draftsVersion = useShownDraftsVersion(changeRequest);
  const drafts = task?.drafts ?? [];
  const { count } = describeYes(drafts, changeRequest.status, copy);
  const wasSentBack = changeRequest.status === "changes_requested";
  if (count === 0) return null;
  return (
    <NativeActionBar>
      {approve.error ? (
        <NativeInlineError message={whyFailed(approve.error)} onReset={() => approve.reset()} />
      ) : null}
      {!task && error ? (
        <NativeInlineError message={whyFailed(error)} onReset={() => void refetch()} />
      ) : null}
      <Button
        // Before all of it is here nobody can know what the yes is to.
        disabled={approve.isPending || !task || !draftsVersion}
        fullWidth
        label={count > 1 ? fill(copy.okMany, { count }) : copy.ok}
        loading={approve.isPending}
        onPress={() =>
          approve.mutate(
            { taskId, draftsVersion: draftsVersion ?? undefined },
            // Nothing is left to do here, and the list has whatever waits next.
            { onSuccess: () => router.replace("/drawer/tasks") },
          )
        }
        variant={wasSentBack ? "secondary" : "primary"}
      />
      {wasSentBack ? null : (
        <Button
          disabled={approve.isPending}
          fullWidth
          label={copy.different}
          onPress={onDifferent}
          variant="ghost"
        />
      )}
    </NativeActionBar>
  );
}

const styles = StyleSheet.create({
  words: { gap: spacing[2], paddingHorizontal: 14, paddingVertical: spacing[2] },
});
