import type { TaskVO, UpdateTaskInput } from "busabase-contract/domains/tasks/types";
import { fill } from "busabase-core/domains/tasks/utils/task-view";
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
import { useTaskActions, useTaskPeople } from "../hooks/use-tasks";
import { dayChoices, NO_DAY } from "../utils/day-choices";
import { peopleChoices } from "../utils/people-choices";

export type TaskSheetKind =
  | "more"
  | "write"
  | "day"
  | "hand-over"
  | "limit"
  | "call-off"
  | "finish"
  | "reopen";

interface TaskSheetProps {
  task: TaskVO;
  /** Null: closed. */
  kind: TaskSheetKind | null;
  onOpen: (kind: TaskSheetKind | null) => void;
  /** Shown here only when it is not the main button already. */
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
  const people = useTaskPeople(task.place ?? {}, kind === "hand-over");
  const { permissions } = task;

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

  const choices = peopleChoices(
    (people.data ?? []).filter(({ id }) => id !== task.assignee?.id),
    nameOf,
  );
  const chosen = people.data?.find(({ id }) => id === person);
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

  const parts: Record<
    TaskSheetKind,
    { title: string; description?: string; body?: React.ReactNode; buttons?: React.ReactNode }
  > = {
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
              title={copy.complete}
            />
          ) : null}
          {permissions.edit ? (
            <NativeRow onPress={() => onOpen("day")} title={copy.changeDay} />
          ) : null}
          {permissions.reassign ? (
            <NativeRow onPress={() => onOpen("hand-over")} title={copy.handOver} />
          ) : null}
          {permissions.edit && task.visibility === "public" ? (
            <NativeRow onPress={() => onOpen("limit")} title={copy.limit} />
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
    "hand-over": {
      title: copy.handOverTitle,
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
          searchLabel={copy.findPerson}
          selected={person ? [person] : []}
        />
      ),
      buttons: (
        <Button
          disabled={!chosen || change.isPending}
          fullWidth
          label={chosen ? fill(copy.handOverConfirm, { name: nameOf(chosen) }) : copy.handOver}
          loading={change.isPending}
          onPress={() => chosen && save({ assignee: chosen.id })}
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
