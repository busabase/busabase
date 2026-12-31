import type { TaskVO, UpdateTaskInput } from "busabase-contract/domains/tasks/types";
import {
  canPassOn,
  fill,
  nameFinish,
  nextInTask,
} from "busabase-core/domains/tasks/utils/task-view";
import { useState } from "react";
import { StyleSheet, Text } from "react-native";
import {
  NativeActionBar,
  NativeBottomSheet,
  NativeChoiceList,
  NativeInlineError,
  NativeLoadingState,
  NativeRow,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { TextInput } from "~/components/ui/TextInput";
import { MentionInput } from "~/domains/review/components/MentionInput";
import { useI18n } from "~/i18n";
import { typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useTaskCopy } from "../hooks/use-task-copy";
import type { useTaskWriter } from "../hooks/use-task-writer";
import { useTaskActions, useTaskPeople, useTaskTeams } from "../hooks/use-tasks";
import { askedChoices, toAsked } from "../utils/asked-choices";
import { canHaveFirstDay, dayChoices, firstDayChoices, NO_DAY } from "../utils/day-choices";

export type TaskSheetKind =
  | "more"
  | "write"
  | "day"
  | "first-day"
  | "hand-over"
  | "pass-on"
  | "limit"
  | "call-off"
  | "finish"
  | "reopen";

interface TaskSheetProps {
  task: TaskVO;
  /** Null: closed. */
  kind: TaskSheetKind | null;
  onOpen: (kind: TaskSheetKind | null) => void;
  /** Only when it is not a button already. */
  onComplete?: () => void;
  writer: ReturnType<typeof useTaskWriter>;
}

export const localTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Everything about a task that is not the one thing to do now. One sheet that
 * changes what it shows: a phone cannot open a second one while the first is
 * still going away.
 */
export function TaskSheet({ kind, onComplete, onOpen, task, writer }: TaskSheetProps) {
  const { t } = useI18n();
  const tokens = useTokens();
  const { copy, locale, nameOf, whyFailed } = useTaskCopy();
  const { change } = useTaskActions();
  const [shown, setShown] = useState<TaskSheetKind>("more");
  const [person, setPerson] = useState<string | null>(null);
  const [note, setNote] = useState("");
  // What it showed last stays in it while it slides away.
  if (kind && kind !== shown) setShown(kind);
  const isHandingOver = kind === "hand-over" || kind === "pass-on";
  const people = useTaskPeople(task.place ?? {}, isHandingOver);
  const teams = useTaskTeams(task.place ?? {}, isHandingOver);
  const { permissions } = task;
  const joined = new Set((task.participants ?? []).map(({ id }) => id));

  const close = () => {
    if (change.isPending || writer.isPending) return;
    change.reset();
    setPerson(null);
    onOpen(null);
  };
  const save = (input: Omit<UpdateTaskInput, "taskId">) =>
    change.mutate(
      { taskId: task.id, ...input },
      {
        onSuccess: () => {
          setPerson(null);
          setNote("");
          onOpen(null);
        },
      },
    );

  const choices = askedChoices(
    (people.data ?? []).filter(
      ({ id }) => id !== task.assignee?.id && !(shown === "pass-on" && id === task.turn?.id),
    ),
    teams.filter(({ id }) => id !== task.team?.id),
    nameOf,
    copy,
    joined,
  );
  // The only other one in it is most likely next.
  const [next, ...more] = nextInTask(task);
  const selected = person ?? (shown === "pass-on" && more.length === 0 ? next?.id : null);
  const chosen = choices.find(({ id }) => id === selected);
  const confirm = (label: string, input: Omit<UpdateTaskInput, "taskId">, destructive = true) => (
    <>
      <Button
        disabled={change.isPending}
        fullWidth
        label={label}
        loading={change.isPending}
        onPress={() => save(input)}
        variant={destructive ? "destructive" : "primary"}
      />
      <Button
        disabled={change.isPending}
        fullWidth
        label={t.common.cancel}
        onPress={close}
        variant="ghost"
      />
    </>
  );

  const handOver = {
    title: task.assignee ? copy.handOverTitle : copy.assignTitle,
    body: people.isPending ? (
      <NativeLoadingState label={t.common.loading} />
    ) : people.isError ? (
      <NativeInlineError message={whyFailed(people.error)} />
    ) : choices.length === 0 ? (
      <Text style={[typography.body, { color: tokens.mutedForeground }]}>
        {task.place?.name ? fill(copy.noPersonHere, { place: task.place.name }) : copy.noPerson}
      </Text>
    ) : (
      <NativeChoiceList
        choices={choices}
        onToggle={setPerson}
        searchLabel={teams.length > 0 ? copy.findPersonOrGroup : copy.findPerson}
        selected={chosen ? [chosen.id] : []}
      />
    ),
    buttons: (
      <Button
        disabled={!chosen || change.isPending}
        fullWidth
        label={
          chosen
            ? fill(task.assignee ? copy.handOverConfirm : copy.create, { name: chosen.name })
            : shown === "pass-on"
              ? copy.passOn
              : task.assignee
                ? copy.handOver
                : copy.assign
        }
        loading={change.isPending}
        onPress={() => chosen && save(toAsked(chosen.id))}
      />
    ),
  };

  const parts: Record<
    TaskSheetKind,
    { title: string; description?: string; body?: React.ReactNode; buttons?: React.ReactNode }
  > = {
    "hand-over": handOver,
    "pass-on": { ...handOver, title: copy.passOnTitle },
    more: {
      title: copy.more,
      body: (
        <>
          {onComplete ? (
            <NativeRow
              onPress={() => {
                onOpen(null);
                onComplete();
              }}
              title={nameFinish(task, copy)}
            />
          ) : null}
          {permissions.edit ? (
            <NativeRow onPress={() => onOpen("day")} title={copy.changeDay} />
          ) : null}
          {permissions.edit && canHaveFirstDay(task, new Date()) ? (
            <NativeRow
              onPress={() => onOpen("first-day")}
              title={task.startDate ? copy.firstDay : copy.addFirstDay}
            />
          ) : null}
          {permissions.reassign && !canPassOn(task) ? (
            <NativeRow
              onPress={() => onOpen("hand-over")}
              title={task.assignee ? copy.handOver : copy.assign}
            />
          ) : null}
          {permissions.edit && task.assignee && task.visibility === "public" ? (
            <NativeRow onPress={() => onOpen("limit")} title={copy.limit} />
          ) : null}
          {permissions.leave ? (
            <NativeRow
              last={!permissions.cancel}
              onPress={() => save({ leave: true })}
              title={copy.leave}
            />
          ) : null}
          {permissions.cancel ? (
            <NativeRow destructive last onPress={() => onOpen("call-off")} title={copy.callOff} />
          ) : null}
        </>
      ),
    },
    write: {
      title: writer.label,
      body: (
        <>
          <MentionInput draft={writer.draft} label={copy.say} placeholder={writer.placeholder} />
          {writer.target ? (
            <Text style={[typography.small, { color: tokens.mutedForeground }]}>
              {writer.target}
            </Text>
          ) : null}
        </>
      ),
      buttons: (
        <Button
          disabled={writer.isPending || !writer.draft.body.trim()}
          fullWidth
          label={writer.submitLabel}
          loading={writer.isPending}
          onPress={() =>
            writer.send().then(
              () => onOpen(null),
              // Shown above the button; the words stay in the box.
              () => undefined,
            )
          }
        />
      ),
    },
    day: {
      title: copy.day,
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
    limit: {
      title: `${copy.limit}?`,
      description: copy.limitBody,
      buttons: confirm(copy.limitConfirm, { visibility: "involved" }, false),
    },
    "call-off": {
      title: `${copy.callOff}?`,
      description: copy.callOffBody,
      buttons: confirm(copy.callOff, { status: "cancelled" }),
    },
    finish: {
      title: copy.dropTitle,
      description: copy.dropBody,
      buttons: confirm(copy.dropConfirm, { status: "done", discardDrafts: true }),
    },
    reopen: {
      title: copy.notDone,
      body: (
        <TextInput
          accessibilityLabel={copy.notDonePlaceholder}
          multiline
          onChangeText={setNote}
          placeholder={copy.notDonePlaceholder}
          style={styles.note}
          textAlignVertical="top"
          value={note}
        />
      ),
      buttons: confirm(
        copy.notDone,
        { status: "open", ...(note.trim() ? { note: note.trim() } : {}) },
        false,
      ),
    },
  };
  const part = parts[shown];
  const problem = shown === "write" ? writer.error : change.error;

  return (
    <NativeBottomSheet
      description={part.description}
      footer={
        part.buttons || problem ? (
          <NativeActionBar>
            {problem ? <NativeInlineError message={whyFailed(problem)} /> : null}
            {part.buttons}
          </NativeActionBar>
        ) : undefined
      }
      maxHeight="85%"
      onClose={close}
      showCloseButton
      title={part.title}
      visible={kind !== null}
    >
      {part.body}
    </NativeBottomSheet>
  );
}

const styles = StyleSheet.create({ note: { minHeight: 94, paddingTop: 12 } });
