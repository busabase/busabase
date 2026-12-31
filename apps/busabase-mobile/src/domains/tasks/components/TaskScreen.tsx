import type { TaskDetailVO, TaskVO } from "busabase-contract/domains/tasks/types";
import {
  canFinishInMenu,
  canFinishToo,
  canPassOn,
  describeDraft,
  describeDue,
  describeTaskPeople,
  describeTogether,
  draftsToDecide,
  explainTaskState,
  fill,
  isTaskGroupId,
  mainTaskAction,
} from "busabase-core/domains/tasks/utils/task-view";
import { type Href, useLocalSearchParams, useRouter } from "expo-router";
import { ArrowLeft, CalendarDays, FileText, ListTodo, MoreHorizontal } from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  NativeActionBar,
  NativeEmptyState,
  NativeInlineError,
  NativeLoadingState,
  NativeRow,
  NativeSection,
} from "~/components/native-screen";
import { RichText } from "~/components/RichText";
import { Button } from "~/components/ui/Button";
import { useConnection } from "~/connection/connection-store";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useI18n } from "~/i18n";
import { mobile, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useTaskCopy } from "../hooks/use-task-copy";
import { useTaskWriter } from "../hooks/use-task-writer";
import { useMarkTaskSeen, useTask, useTaskActions, useTaskPage } from "../hooks/use-tasks";
import { taskWebUrl } from "../utils/brief-markdown";
import { placeDestination } from "../utils/place-destination";
import { TaskListRow } from "./TaskListRow";
import { TaskLoadProblem, TaskLock, TaskNote, TaskStateChip } from "./TaskParts";
import { TaskSheet, type TaskSheetKind } from "./TaskSheet";
import { TaskTimeline } from "./TaskTimeline";

/** One request asks at most this many people. */
const MAX_IN_ONE_GO = 50;

interface FrameProps {
  children: ReactNode;
  footer?: ReactNode;
  headerAction?: ReactNode;
  isRefreshing?: boolean;
  onRefresh?: () => void;
}

function Frame({ children, footer, headerAction, isRefreshing, onRefresh }: FrameProps) {
  const { t } = useI18n();
  const tokens = useTokens();
  const router = useRouter();
  const { copy } = useTaskCopy();
  return (
    <DrawerScaffold
      footer={footer}
      headerAction={headerAction}
      headerLeading={
        <Pressable
          accessibilityLabel={t.recordView.goBack}
          accessibilityRole="button"
          hitSlop={mobile.hitSlop}
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/drawer/tasks"))}
        >
          <ArrowLeft color={tokens.foreground} size={22} />
        </Pressable>
      }
      onRefresh={onRefresh}
      refreshing={isRefreshing}
      title={copy.title}
    >
      {children}
    </DrawerScaffold>
  );
}

function Brief({ brief, id }: Pick<TaskVO, "brief" | "id">) {
  const tokens = useTokens();
  const { copy } = useTaskCopy();
  const { connection } = useConnection().state;
  const webUrl = connection ? taskWebUrl(connection, id) : null;
  const parts = [
    [copy.why, brief.why],
    [copy.materials, brief.materials],
    [copy.doneWhen, brief.doneWhen],
  ].filter((part): part is [string, string] => Boolean(part[1]));
  return parts.map(([label, text]) => (
    <View key={label}>
      <Text style={[typography.small, { color: tokens.mutedForeground }]}>{label}</Text>
      <RichText webUrl={webUrl}>{text}</RichText>
    </View>
  ));
}

/** What was prepared, in the words of whoever prepared it. */
function Drafts({ task }: { task: TaskVO }) {
  const router = useRouter();
  const { copy } = useTaskCopy();
  const [only, ...more] = task.drafts;
  if (!only) return null;
  if (more.length === 0) return only.message ? <TaskNote>{only.message}</TaskNote> : null;
  return (
    <View>
      {task.drafts.map((draft, index) => (
        <NativeRow
          key={draft.changeRequestId}
          last={index === task.drafts.length - 1}
          onPress={
            draft.href
              ? () =>
                  router.push({
                    pathname: "/change-requests/[id]",
                    params: { id: draft.changeRequestId },
                  })
              : undefined
          }
          title={draft.href ? (describeDraft(draft) ?? copy.look) : copy.draftHidden}
        />
      ))}
    </View>
  );
}

/** What it is about, when, and what it belongs to: each opens or changes itself. */
function Facts({ onChangeDay, task }: { onChangeDay: () => void; task: TaskVO }) {
  const tokens = useTokens();
  const router = useRouter();
  const { t } = useI18n();
  const { copy, locale } = useTaskCopy();
  const { group, permissions, place } = task;
  const destination = placeDestination(place);
  const due = describeDue(task, copy, locale, new Date());
  const icon = { color: tokens.mutedForeground, size: 18 };
  return (
    <View>
      {place?.name ? (
        <NativeRow
          leading={<FileText {...icon} />}
          onPress={destination ? () => router.push(destination as Href) : undefined}
          title={place.name}
        />
      ) : null}
      {due || permissions.edit ? (
        <NativeRow
          destructive={task.overdue}
          leading={<CalendarDays {...icon} />}
          onPress={permissions.edit ? onChangeDay : undefined}
          title={due ?? t.tasks.noDay}
        />
      ) : null}
      {group && group.total > 1 ? (
        <NativeRow
          leading={<ListTodo {...icon} />}
          onPress={() => router.push({ pathname: "/tasks/[id]", params: { id: group.id } })}
          title={[
            group.title === task.title ? null : group.title,
            fill(copy.groupProgress, { done: group.done, total: group.total }),
          ]
            .filter(Boolean)
            .join(" · ")}
        />
      ) : null}
    </View>
  );
}

function OneTask({
  isRefreshing,
  missed,
  onRefresh,
  task,
}: {
  isRefreshing: boolean;
  /** They pressed "I'll do it" in a list, and somebody else was faster. */
  missed: boolean;
  onRefresh: () => void;
  task: TaskDetailVO;
}) {
  const tokens = useTokens();
  const router = useRouter();
  const { copy, locale, nameOf, whyFailed } = useTaskCopy();
  const { change } = useTaskActions();
  const [sheet, setSheet] = useState<TaskSheetKind | null>(null);
  const writer = useTaskWriter(task, sheet === "write");
  useMarkTaskSeen(task);

  const { permissions } = task;
  const main = mainTaskAction(task);
  const finishesToo = canFinishToo(task);
  const finishesInMenu = !finishesToo && canFinishInMenu(task);
  const passesOn = canPassOn(task);
  const together = describeTogether(task, copy, nameOf, locale);
  const explanation = explainTaskState(task, copy);
  const [draft] = draftsToDecide(task);
  const destination = placeDestination(task.place);
  const hasDrafts = task.drafts.some(({ state }) => state === "needs_yes" || state === "redoing");
  const complete = () =>
    hasDrafts ? setSheet("finish") : change.mutate({ taskId: task.id, status: "done" });
  const write = () => {
    writer.prepare();
    setSheet("write");
  };
  const canDoMore =
    permissions.edit ||
    (permissions.reassign && !passesOn) ||
    permissions.leave ||
    permissions.cancel ||
    finishesInMenu;

  const mainButton =
    main === "look" && draft ? (
      <Button
        fullWidth
        label={copy.look}
        onPress={() =>
          router.push({
            pathname: "/change-requests/[id]",
            params: { id: draft.changeRequestId },
          })
        }
      />
    ) : main === "complete" ? (
      <Button fullWidth label={copy.complete} loading={change.isPending} onPress={complete} />
    ) : main === "take" ? (
      <Button
        fullWidth
        label={copy.take}
        loading={change.isPending}
        onPress={() => change.mutate({ taskId: task.id, take: true })}
      />
    ) : main === "reply" ? (
      <Button fullWidth label={copy.reply} onPress={write} />
    ) : main === "visit" && destination ? (
      <Button
        fullWidth
        label={copy.look}
        onPress={() => router.push(destination as Href)}
        variant="secondary"
      />
    ) : null;
  const canWrite = permissions.comment && main !== "reply";

  return (
    <Frame
      footer={
        mainButton || canWrite || permissions.join || permissions.reopen || change.error ? (
          <NativeActionBar>
            {change.error ? (
              <NativeInlineError message={whyFailed(change.error)} onReset={() => change.reset()} />
            ) : null}
            {mainButton}
            {finishesToo ? (
              <Button
                fullWidth
                label={copy.complete}
                loading={change.isPending}
                onPress={complete}
                variant="secondary"
              />
            ) : null}
            {passesOn ? (
              <Button
                disabled={change.isPending}
                fullWidth
                label={copy.passOn}
                onPress={() => setSheet("pass-on")}
                variant="secondary"
              />
            ) : null}
            {permissions.join ? (
              <Button
                fullWidth
                label={copy.join}
                loading={change.isPending}
                onPress={() => change.mutate({ taskId: task.id, join: true })}
                variant="secondary"
              />
            ) : null}
            {permissions.reopen ? (
              <Button
                disabled={change.isPending}
                fullWidth
                label={task.status === "done" ? copy.notDone : copy.stillNeeded}
                onPress={() =>
                  task.status === "done"
                    ? setSheet("reopen")
                    : change.mutate({ taskId: task.id, status: "open" })
                }
                variant="secondary"
              />
            ) : null}
            {canWrite ? (
              <Button fullWidth label={writer.label} onPress={write} variant="ghost" />
            ) : null}
          </NativeActionBar>
        ) : undefined
      }
      headerAction={
        canDoMore ? (
          <Pressable
            accessibilityLabel={copy.more}
            accessibilityRole="button"
            hitSlop={mobile.hitSlop}
            onPress={() => setSheet("more")}
          >
            <MoreHorizontal color={tokens.foreground} size={22} />
          </Pressable>
        ) : undefined
      }
      isRefreshing={isRefreshing}
      onRefresh={onRefresh}
    >
      <View style={styles.body}>
        <View style={styles.head}>
          <Text
            accessibilityRole="header"
            selectable
            style={[typography.h1, { color: tokens.foreground }]}
          >
            {task.title}
          </Text>
          <View style={styles.line}>
            <TaskStateChip task={task} />
            {task.visibility === "involved" ? <TaskLock /> : null}
            <Text
              numberOfLines={1}
              style={[typography.small, styles.people, { color: tokens.mutedForeground }]}
            >
              {describeTaskPeople(task, copy, nameOf)}
            </Text>
          </View>
          {together ? (
            <Text style={[typography.small, { color: tokens.mutedForeground }]}>{together}</Text>
          ) : null}
        </View>
        {missed && task.assignee && !task.you.assignee ? (
          <TaskNote>{fill(copy.alreadyTaken, { name: nameOf(task.assignee) })}</TaskNote>
        ) : null}
        {explanation ? (
          <Text style={[typography.body, { color: tokens.foreground }]}>{explanation}</Text>
        ) : null}
        <Drafts task={task} />
        {task.newWords && draft ? (
          <TaskNote intro={fill(copy.saidAfterDraft, { name: nameOf(task.newWords.author) })}>
            {task.newWords.text}
          </TaskNote>
        ) : null}
        <Brief brief={task.brief} id={task.id} />
      </View>
      <NativeSection>
        <Facts onChangeDay={() => setSheet("day")} task={task} />
      </NativeSection>
      <NativeSection title={copy.history}>
        <TaskTimeline task={task} />
      </NativeSection>
      <TaskSheet
        kind={sheet}
        onComplete={finishesInMenu ? complete : undefined}
        onOpen={setSheet}
        task={task}
        writer={writer}
      />
    </Frame>
  );
}

function OneTaskScreen({ missed, taskId }: { missed: boolean; taskId: string }) {
  const { t } = useI18n();
  const query = useTask(taskId);
  if (query.data) {
    return (
      <OneTask
        isRefreshing={query.isRefetching}
        missed={missed}
        onRefresh={() => void query.refetch()}
        task={query.data}
      />
    );
  }
  return (
    <Frame>
      {query.isError ? (
        <TaskLoadProblem error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <NativeLoadingState label={t.common.loading} />
      )}
    </Frame>
  );
}

/** Everything asked for in one go. */
function TaskGroupScreen({ groupId }: { groupId: string }) {
  const { t } = useI18n();
  const tokens = useTokens();
  const { copy } = useTaskCopy();
  const query = useTaskPage({ groupId, pageSize: MAX_IN_ONE_GO, status: "all" });
  const tasks = query.data?.items ?? [];
  const group = tasks[0]?.group;
  return (
    <Frame isRefreshing={query.isRefetching} onRefresh={() => void query.refetch()}>
      {query.isPending ? (
        <NativeLoadingState label={t.common.loading} />
      ) : query.isError ? (
        <TaskLoadProblem error={query.error} onRetry={() => void query.refetch()} />
      ) : group ? (
        <>
          <View style={styles.body}>
            <Text style={[typography.h1, { color: tokens.foreground }]}>
              {group.title ?? tasks[0]?.title}
            </Text>
            <Text style={[typography.small, { color: tokens.mutedForeground }]}>
              {fill(copy.groupProgress, { done: group.done, total: group.total })}
            </Text>
          </View>
          <NativeSection>
            {tasks.map((task, index) => (
              <TaskListRow key={task.id} last={index === tasks.length - 1} task={task} />
            ))}
          </NativeSection>
        </>
      ) : (
        <NativeEmptyState description={copy.notFoundBody} title={copy.notFound} />
      )}
    </Frame>
  );
}

export default function TaskScreen() {
  const params = useLocalSearchParams<{ id?: string; missed?: string }>();
  const id = typeof params.id === "string" ? params.id : "";
  return (
    <ConnectionGuard>
      {isTaskGroupId(id) ? (
        <TaskGroupScreen groupId={id} />
      ) : (
        <OneTaskScreen key={id} missed={params.missed === "1"} taskId={id} />
      )}
    </ConnectionGuard>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing[3], marginHorizontal: spacing[5], marginTop: spacing[2] },
  head: { gap: spacing[2] },
  line: { alignItems: "center", flexDirection: "row", gap: spacing[2] },
  people: { flexShrink: 1 },
});
