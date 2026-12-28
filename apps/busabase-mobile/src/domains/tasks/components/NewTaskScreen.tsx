import { MAX_TASK_TITLE_CHARS, type TaskBrief } from "busabase-contract/domains/tasks/types";
import { fill } from "busabase-core/domains/tasks/utils/task-view";
import { newCommentIdempotencyKey } from "busabase-core/logic/comment-mentions";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ArrowLeft, ChevronDown } from "lucide-react-native";
import { type ReactNode, useRef, useState } from "react";
import { Pressable, StyleSheet, Switch, Text, View } from "react-native";
import {
  NativeActionBar,
  NativeChoicePicker,
  NativeInlineError,
  NativeLoadingState,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { TextInput } from "~/components/ui/TextInput";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useI18n } from "~/i18n";
import { mobile, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useTaskCopy } from "../hooks/use-task-copy";
import { useTaskActions, useTaskPeople } from "../hooks/use-tasks";
import { dayChoices, NO_DAY } from "../utils/day-choices";
import { peopleChoices } from "../utils/people-choices";
import { TaskLoadProblem } from "./TaskParts";
import { localTimeZone } from "./TaskSheet";

const DETAILS = ["why", "materials", "doneWhen"] as const satisfies readonly (keyof TaskBrief)[];

const asText = (value: unknown) => (typeof value === "string" && value ? value : undefined);

function Field({ children, label }: { children: ReactNode; label: string }) {
  const tokens = useTokens();
  return (
    <View style={styles.field}>
      <Text style={[typography.small, { color: tokens.mutedForeground }]}>{label}</Text>
      {children}
    </View>
  );
}

/** Asking somebody: what, who and by when. The rest is folded away. */
function NewTaskContent() {
  const params = useLocalSearchParams<{ nodeId?: string; recordId?: string; name?: string }>();
  const content = { nodeId: asText(params.nodeId), recordId: asText(params.recordId) };
  const place = asText(params.name);
  const { t } = useI18n();
  const tokens = useTokens();
  const router = useRouter();
  const { copy, locale, nameOf, whyFailed } = useTaskCopy();
  const { create } = useTaskActions();
  const people = useTaskPeople(content);
  const [title, setTitle] = useState("");
  const [assignees, setAssignees] = useState<string[]>([]);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [brief, setBrief] = useState({ why: "", materials: "", doneWhen: "" });
  const [involved, setInvolved] = useState(false);
  // The same request sent again must not ask anybody twice.
  const attempt = useRef<{ content: string; key: string } | null>(null);

  const leave = () => (router.canGoBack() ? router.back() : router.replace("/drawer/tasks"));
  const submit = () => {
    const written = Object.fromEntries(
      DETAILS.flatMap((part) => (brief[part].trim() ? [[part, brief[part].trim()]] : [])),
    );
    const tasks = assignees.map((assignee) => ({
      ...content,
      assignee,
      brief: written,
      dueDate,
      title: title.trim(),
      visibility: involved ? ("involved" as const) : ("public" as const),
    }));
    const request = JSON.stringify(tasks);
    if (attempt.current?.content !== request) {
      attempt.current = { content: request, key: newCommentIdempotencyKey() };
    }
    create.mutate(
      { idempotencyKey: attempt.current.key, tasks, timeZone: localTimeZone() },
      { onSuccess: leave },
    );
  };

  const [first] = assignees;
  const firstPerson = people.data?.find(({ id }) => id === first);
  const canSubmit = title.trim().length > 0 && first !== undefined && !create.isPending;

  return (
    <DrawerScaffold
      footer={
        <NativeActionBar>
          {create.error ? (
            <NativeInlineError message={whyFailed(create.error)} onReset={() => create.reset()} />
          ) : null}
          <Button
            disabled={!canSubmit}
            fullWidth
            label={
              create.isPending
                ? copy.creating
                : assignees.length > 1
                  ? fill(copy.createMany, { count: assignees.length })
                  : firstPerson
                    ? fill(copy.create, { name: nameOf(firstPerson) })
                    : copy.createPlain
            }
            loading={create.isPending}
            onPress={submit}
          />
        </NativeActionBar>
      }
      headerLeading={
        <Pressable
          accessibilityLabel={t.recordView.goBack}
          accessibilityRole="button"
          hitSlop={mobile.hitSlop}
          onPress={leave}
        >
          <ArrowLeft color={tokens.foreground} size={22} />
        </Pressable>
      }
      subtitle={place ? fill(copy.on, { place }) : undefined}
      title={copy.newTask}
    >
      {people.isPending ? (
        <NativeLoadingState label={t.common.loading} />
      ) : people.isError ? (
        <TaskLoadProblem error={people.error} onRetry={() => void people.refetch()} />
      ) : (
        <View style={styles.form}>
          <Field label={copy.what}>
            <TextInput
              accessibilityLabel={copy.what}
              maxLength={MAX_TASK_TITLE_CHARS}
              multiline
              onChangeText={setTitle}
              placeholder={copy.whatPlaceholder}
              style={styles.what}
              value={title}
            />
          </Field>
          <Field label={copy.who}>
            <NativeChoicePicker
              choices={peopleChoices(people.data, nameOf)}
              label={copy.who}
              multiple
              onClear={() => setAssignees([])}
              onToggle={(id) =>
                setAssignees((current) =>
                  current.includes(id) ? current.filter((other) => other !== id) : [...current, id],
                )
              }
              searchLabel={copy.findPerson}
              selected={assignees}
            />
            {assignees.length > 1 ? (
              <Text style={[typography.small, { color: tokens.mutedForeground }]}>
                {copy.eachOne}
              </Text>
            ) : null}
          </Field>
          <Field label={copy.day}>
            <NativeChoicePicker
              choices={dayChoices(new Date(), locale, t.tasks.noDay)}
              label={copy.day}
              onClear={() => setDueDate(null)}
              onToggle={(day) => setDueDate(day === NO_DAY ? null : day)}
              required
              selected={[dueDate ?? NO_DAY]}
            />
          </Field>
          {showDetails ? (
            <>
              {DETAILS.map((part) => (
                <Field key={part} label={copy[part]}>
                  <TextInput
                    accessibilityLabel={copy[part]}
                    maxLength={5000}
                    multiline
                    onChangeText={(text) => setBrief((current) => ({ ...current, [part]: text }))}
                    style={styles.detail}
                    textAlignVertical="top"
                    value={brief[part]}
                  />
                </Field>
              ))}
              <View style={styles.lock}>
                <Text style={[typography.body, styles.lockLabel, { color: tokens.foreground }]}>
                  {copy.lockLabel}
                </Text>
                <Switch
                  accessibilityLabel={copy.lockLabel}
                  onValueChange={setInvolved}
                  value={involved}
                />
              </View>
            </>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: false }}
              hitSlop={mobile.hitSlop}
              onPress={() => setShowDetails(true)}
              style={styles.more}
            >
              <Text style={[typography.body, { color: tokens.mutedForeground }]}>
                {copy.details}
              </Text>
              <ChevronDown color={tokens.mutedForeground} size={16} />
            </Pressable>
          )}
        </View>
      )}
    </DrawerScaffold>
  );
}

export default function NewTaskScreen() {
  return (
    <ConnectionGuard>
      <NewTaskContent />
    </ConnectionGuard>
  );
}

const styles = StyleSheet.create({
  detail: { minHeight: 72, paddingTop: 12 },
  field: { gap: spacing[1] + 2 },
  form: { gap: spacing[4], marginHorizontal: spacing[5], marginTop: spacing[3] },
  lock: { alignItems: "center", flexDirection: "row", gap: spacing[3] },
  lockLabel: { flex: 1 },
  more: { alignItems: "center", alignSelf: "flex-start", flexDirection: "row", gap: spacing[1] },
  what: { minHeight: 48, paddingTop: 12 },
});
