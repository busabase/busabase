import type {
  PersonalTaskVO,
  UpdatePersonalTaskInput,
} from "busabase-contract/domains/personal-tasks/types";
import { MAX_TASK_TITLE_CHARS } from "busabase-contract/domains/tasks/types";
import {
  describePersonalLink,
  willRemind,
} from "busabase-core/domains/personal-tasks/utils/personal-view";
import {
  describeDay,
  describeDays,
  fill,
  localDay,
} from "busabase-core/domains/tasks/utils/task-view";
import { newCommentIdempotencyKey } from "busabase-core/logic/comment-mentions";
import { useRouter } from "expo-router";
import { ChevronDown, ChevronRight } from "lucide-react-native";
import { markdownWithoutMarks } from "openlib/utils/markdown-preview";
import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  NativeActionBar,
  NativeBottomSheet,
  NativeChoiceList,
  NativeChoicePicker,
  NativeEmptyState,
  NativeInlineError,
  NativeLoadingState,
  NativeRow,
  NativeSection,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { TextInput } from "~/components/ui/TextInput";
import { useConnection } from "~/connection/connection-store";
import { TaskLoadProblem } from "~/domains/tasks/components/TaskParts";
import { localTimeZone } from "~/domains/tasks/components/TaskSheet";
import { useTaskCopy } from "~/domains/tasks/hooks/use-task-copy";
import {
  canHaveFirstDay,
  dayChoices,
  firstDayChoices,
  NO_DAY,
} from "~/domains/tasks/utils/day-choices";
import { useI18n } from "~/i18n";
import { spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { usePersonalTaskActions, usePersonalTaskPage } from "../hooks/use-personal-tasks";

/** One person rarely writes down more; the oldest days are on top anyway. */
const MOST = 100;
const FINISHED = 20;

/** One person's own server: no accounts, no mail, and nobody to hand anything to. */
const useIsAlone = (): boolean => {
  const { state } = useConnection();
  return state.status === "connected" && state.connection.mode !== "cloud";
};

/** What the reader wrote down for themselves. Nobody else sees any of it. */
export function PersonalTasks() {
  const { t } = useI18n();
  const { copy } = useTaskCopy();
  const open = usePersonalTaskPage({ pageSize: MOST });
  // Read again only when somebody opens the section; the number is enough before.
  const [showsDone, setShowsDone] = useState(false);
  const done = usePersonalTaskPage(
    { pageSize: showsDone ? FINISHED : 1, status: "done" },
    open.isSuccess,
  );
  const [touched, setTouched] = useState<PersonalTaskVO | null>(null);
  const isAlone = useIsAlone();
  const tokens = useTokens();

  if (open.isPending) return <NativeLoadingState label={t.common.loading} />;
  if (open.isError) {
    return <TaskLoadProblem error={open.error} onRetry={() => void open.refetch()} />;
  }
  const { items } = open.data;
  const sections = [
    { tasks: items.filter(willRemind), title: copy.personalSoon },
    { tasks: items.filter((task) => !willRemind(task)), title: copy.personalLater },
  ].filter(({ tasks }) => tasks.length > 0);
  const Chevron = showsDone ? ChevronDown : ChevronRight;
  return (
    <>
      <QuickAdd />
      {sections.map(({ tasks, title }) => (
        <NativeSection caption={`${tasks.length}`} key={title} title={title}>
          {tasks.map((task, index) => (
            <PersonalRow
              key={task.id}
              last={index === tasks.length - 1}
              onMore={() => setTouched(task)}
              task={task}
            />
          ))}
        </NativeSection>
      ))}
      {items.length === 0 ? (
        <NativeEmptyState
          description={isAlone ? copy.personalEmptyAlone : copy.personalEmptyBody}
          title={copy.personalEmpty}
        />
      ) : null}
      {done.data?.total ? (
        <NativeSection>
          <NativeRow
            last={!showsDone}
            onPress={() => setShowsDone(!showsDone)}
            title={`${copy.finished} · ${done.data.total}`}
            trailing={<Chevron color={tokens.mutedForeground} size={18} />}
          />
          {showsDone
            ? done.data.items.map((task, index, all) => (
                <PersonalRow key={task.id} last={index === all.length - 1} task={task} />
              ))
            : null}
        </NativeSection>
      ) : null}
      {touched ? (
        <PersonalSheet key={touched.id} onClosed={() => setTouched(null)} task={touched} />
      ) : null}
    </>
  );
}

/** What and which day. Today unless they say otherwise, or look at another one. */
export function QuickAdd({ day: usual }: { day?: string }) {
  const { t } = useI18n();
  const { copy, locale, whyFailed } = useTaskCopy();
  const { create } = usePersonalTaskActions();
  const today = localDay(new Date());
  const [title, setTitle] = useState("");
  // Undefined is "not chosen", so that an app left open overnight still means today.
  const [chosen, setChosen] = useState<string | null | undefined>();
  const day = chosen === undefined ? (usual ?? today) : chosen;
  // The same line sent again must not be written down twice.
  const attempt = useRef<{ content: string; key: string } | null>(null);
  const submit = () => {
    const task = { dueDate: day, title: title.trim() };
    const content = JSON.stringify(task);
    if (attempt.current?.content !== content) {
      attempt.current = { content, key: newCommentIdempotencyKey() };
    }
    create.mutate(
      { ...task, idempotencyKey: attempt.current.key, timeZone: localTimeZone() },
      {
        onSuccess: () => {
          attempt.current = null;
          setTitle("");
          setChosen(undefined);
        },
      },
    );
  };
  return (
    <View style={styles.add}>
      <TextInput
        accessibilityLabel={copy.personalWhat}
        maxLength={MAX_TASK_TITLE_CHARS}
        onChangeText={setTitle}
        placeholder={copy.personalWhat}
        value={title}
      />
      {title.trim() ? (
        <View style={styles.line}>
          <View style={styles.day}>
            <NativeChoicePicker
              choices={dayChoices(new Date(), locale, t.tasks.noDay, usual)}
              label={copy.personalDay}
              onClear={() => setChosen(null)}
              onToggle={(picked) => setChosen(picked === NO_DAY ? null : picked)}
              required
              selected={[day ?? NO_DAY]}
            />
          </View>
          <Button
            disabled={create.isPending}
            label={day ? copy.personalAdd : copy.personalKeep}
            onPress={submit}
          />
        </View>
      ) : null}
      {create.error ? <NativeInlineError message={whyFailed(create.error)} /> : null}
    </View>
  );
}

export function PersonalRow({
  isAmongOthers = false,
  last,
  onMore,
  task,
}: {
  /** Beside tasks of the space it says whose it is. */
  isAmongOthers?: boolean;
  last: boolean;
  /** Not there on a finished one. */
  onMore?: () => void;
  task: PersonalTaskVO;
}) {
  const tokens = useTokens();
  const { copy, locale, whyFailed } = useTaskCopy();
  const { change } = usePersonalTaskActions();
  const isDone = task.doneAt !== null;
  const now = new Date();
  const day = task.doneAt
    ? fill(copy.personalFinishedOn, {
        day: describeDay(localDay(new Date(task.doneAt)), locale, now),
      })
    : describeDays(task, locale, now);
  const about = [
    isAmongOthers ? copy.calendarPersonal : null,
    task.via ? fill(copy.personalVia, { agent: task.via }) : null,
    describePersonalLink(task, copy),
  ]
    .filter(Boolean)
    .join(" · ");
  const words = (
    <>
      <Text
        style={[typography.bodyEm, { color: isDone ? tokens.mutedForeground : tokens.foreground }]}
      >
        {task.title}
      </Text>
      {day || about ? (
        <Text numberOfLines={2} style={[typography.small, { color: tokens.mutedForeground }]}>
          {day ? (
            <Text style={task.overdue ? { color: tokens.rejected.text } : undefined}>{day}</Text>
          ) : null}
          {`${day && about ? " · " : ""}${about}`}
        </Text>
      ) : null}
      {task.note && !isDone ? (
        <Text numberOfLines={3} style={[typography.small, { color: tokens.mutedForeground }]}>
          {markdownWithoutMarks(task.note)}
        </Text>
      ) : null}
    </>
  );
  return (
    <View
      style={[
        styles.row,
        !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: tokens.border },
      ]}
    >
      <View style={styles.line}>
        {onMore ? (
          <Pressable
            accessibilityHint={copy.more}
            accessibilityRole="button"
            onPress={onMore}
            style={({ pressed }) => [styles.words, { opacity: pressed ? 0.72 : 1 }]}
          >
            {words}
          </Pressable>
        ) : (
          <View style={styles.words}>{words}</View>
        )}
        <Button
          disabled={change.isPending}
          label={isDone ? copy.personalNotDone : copy.complete}
          onPress={() => change.mutate({ done: !isDone, personalTaskId: task.id })}
          variant={isDone ? "ghost" : "secondary"}
        />
      </View>
      {change.error ? <NativeInlineError message={whyFailed(change.error)} /> : null}
    </View>
  );
}

type SheetKind = "more" | "day" | "first-day" | "reword" | "delete";

/** Everything but the one button. It shows one thing at a time, like a task's. */
export function PersonalSheet({ onClosed, task }: { onClosed: () => void; task: PersonalTaskVO }) {
  const { t } = useI18n();
  const router = useRouter();
  const { copy, locale, whyFailed } = useTaskCopy();
  const { change, remove } = usePersonalTaskActions();
  const isAlone = useIsAlone();
  const [kind, setKind] = useState<SheetKind>("more");
  const [words, setWords] = useState(task.title);
  const isPending = change.isPending || remove.isPending;
  const error = change.error ?? remove.error;
  const save = (input: Omit<UpdatePersonalTaskInput, "personalTaskId">) =>
    change.mutate({ personalTaskId: task.id, ...input }, { onSuccess: onClosed });
  /** It becomes a task of the open space, and then others can read it. */
  const handOver = () => {
    onClosed();
    const { link, note, title } = task;
    const isHere = link?.href?.startsWith("/") ?? false;
    const { dueDate, startDate } = task;
    const isAhead = dueDate !== null && dueDate >= localDay(new Date());
    router.push({
      pathname: "/tasks/new",
      params: {
        personalTaskId: task.id,
        title,
        ...(note ? { materials: note } : {}),
        ...(isAhead ? { dueDate, ...(startDate ? { startDate } : {}) } : {}),
        ...(link && isHere && link.type !== "task"
          ? { name: link.name, [link.type === "record" ? "recordId" : "nodeId"]: link.id }
          : {}),
      },
    });
  };

  const parts: Record<
    SheetKind,
    { title: string; description?: string; body?: React.ReactNode; button?: React.ReactNode }
  > = {
    more: {
      title: task.title,
      body: (
        <>
          <NativeRow onPress={() => setKind("day")} title={copy.changeDay} />
          {canHaveFirstDay(task, new Date()) ? (
            <NativeRow
              onPress={() => setKind("first-day")}
              title={task.startDate ? copy.firstDay : copy.addFirstDay}
            />
          ) : null}
          {isAlone ? null : <NativeRow onPress={handOver} title={copy.personalHandOver} />}
          <NativeRow onPress={() => setKind("reword")} title={copy.personalChange} />
          <NativeRow
            destructive
            last
            onPress={() => setKind("delete")}
            title={copy.personalDelete}
          />
        </>
      ),
    },
    day: {
      title: copy.personalDay,
      body: (
        <NativeChoiceList
          choices={dayChoices(new Date(), locale, t.tasks.noDay, task.dueDate)}
          onToggle={(day) =>
            save(day === NO_DAY ? { dueDate: null } : { dueDate: day, timeZone: localTimeZone() })
          }
          selected={[task.dueDate ?? NO_DAY]}
        />
      ),
    },
    "first-day": {
      title: copy.firstDay,
      body: (
        <NativeChoiceList
          choices={firstDayChoices(new Date(), locale, t.tasks.oneDay, task)}
          onToggle={(day) => save({ startDate: day === NO_DAY ? null : day })}
          selected={[task.startDate ?? NO_DAY]}
        />
      ),
    },
    reword: {
      title: copy.personalChange,
      body: (
        <TextInput
          accessibilityLabel={copy.personalChange}
          maxLength={MAX_TASK_TITLE_CHARS}
          multiline
          onChangeText={setWords}
          style={styles.reword}
          value={words}
        />
      ),
      button: (
        <Button
          disabled={isPending || !words.trim()}
          fullWidth
          label={t.common.save}
          loading={isPending}
          onPress={() => save({ title: words.trim() })}
        />
      ),
    },
    delete: {
      title: `${copy.personalDelete}: ${task.title}`,
      description: copy.personalDeleteBody,
      button: (
        <Button
          disabled={isPending}
          fullWidth
          label={copy.personalDelete}
          loading={isPending}
          onPress={() => remove.mutate(task.id, { onSuccess: onClosed })}
          variant="destructive"
        />
      ),
    },
  };
  const part = parts[kind];
  return (
    <NativeBottomSheet
      description={part.description}
      footer={
        part.button || error ? (
          <NativeActionBar>
            {error ? <NativeInlineError message={whyFailed(error)} /> : null}
            {part.button}
          </NativeActionBar>
        ) : undefined
      }
      maxHeight="85%"
      onClose={() => {
        if (!isPending) onClosed();
      }}
      showCloseButton
      title={part.title}
      visible
    >
      {part.body}
    </NativeBottomSheet>
  );
}

const styles = StyleSheet.create({
  add: { gap: spacing[2], marginHorizontal: spacing[5], marginTop: spacing[3] },
  day: { flex: 1 },
  line: { alignItems: "center", flexDirection: "row", gap: spacing[2] },
  reword: { minHeight: 72, paddingTop: 12 },
  row: { gap: spacing[2], paddingHorizontal: 14, paddingVertical: spacing[3] },
  words: { flex: 1, gap: spacing[1], minWidth: 0 },
});
