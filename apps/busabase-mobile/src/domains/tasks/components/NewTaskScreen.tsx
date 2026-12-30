import { MAX_TASK_TITLE_CHARS, type TaskBrief } from "busabase-contract/domains/tasks/types";
import { changeDays, type TaskDays } from "busabase-core/domains/tasks/utils/task-days";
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
import { useConnection } from "~/connection/connection-store";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useI18n } from "~/i18n";
import { mobile, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useTaskCopy } from "../hooks/use-task-copy";
import { useTaskActions, useTaskPeople, useTaskTeams } from "../hooks/use-tasks";
import { askedChoices, isTeamChoice, toAsked } from "../utils/asked-choices";
import { canHaveFirstDay, dayChoices, firstDayChoices, NO_DAY } from "../utils/day-choices";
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
  const params = useLocalSearchParams<{
    nodeId?: string;
    recordId?: string;
    name?: string;
    /** What they had written down for themselves, and now ask somebody else. */
    personalTaskId?: string;
    title?: string;
    materials?: string;
    dueDate?: string;
    startDate?: string;
  }>();
  const content = { nodeId: asText(params.nodeId), recordId: asText(params.recordId) };
  const place = asText(params.name);
  const personalTaskId = asText(params.personalTaskId);
  const materials = asText(params.materials) ?? "";
  const { t } = useI18n();
  const tokens = useTokens();
  const router = useRouter();
  const { copy, locale, nameOf, whyFailed } = useTaskCopy();
  const { create } = useTaskActions();
  const { state } = useConnection();
  const space = state.status === "connected" ? state.connection.selectedSpace?.name : undefined;
  const people = useTaskPeople(content);
  const teams = useTaskTeams(content);
  const [title, setTitle] = useState(asText(params.title) ?? "");
  const [asked, setAsked] = useState<string[]>([]);
  const [days, setDays] = useState<TaskDays>({
    dueDate: asText(params.dueDate) ?? null,
    startDate: asText(params.startDate) ?? null,
  });
  const [addsFirstDay, setAddsFirstDay] = useState(false);
  // What others are about to read must be in sight before it is sent.
  const [showDetails, setShowDetails] = useState(materials !== "");
  const [brief, setBrief] = useState({ why: "", materials, doneWhen: "" });
  const [involved, setInvolved] = useState(false);
  // Two people is what "only the two of us" takes.
  const canLimit = asked.length > 0 && !asked.some(isTeamChoice);
  // The same request sent again must not ask anybody twice.
  const attempt = useRef<{ content: string; key: string } | null>(null);

  const leave = () => (router.canGoBack() ? router.back() : router.replace("/drawer/tasks"));
  const submit = () => {
    const written = Object.fromEntries(
      DETAILS.flatMap((part) => (brief[part].trim() ? [[part, brief[part].trim()]] : [])),
    );
    // Nobody chosen is one task that waits for whoever has time.
    const tasks = (asked.length > 0 ? asked.map(toAsked) : [{}]).map((one) => ({
      ...content,
      ...one,
      brief: written,
      ...days,
      title: title.trim(),
      visibility: involved && canLimit ? ("involved" as const) : ("public" as const),
    }));
    const request = JSON.stringify(tasks);
    if (attempt.current?.content !== request) {
      attempt.current = { content: request, key: newCommentIdempotencyKey() };
    }
    create.mutate(
      { idempotencyKey: attempt.current.key, personalTaskId, tasks, timeZone: localTimeZone() },
      {
        onSuccess: leave,
      },
    );
  };

  const [first, second] = asked;
  const choices = askedChoices(people.data ?? [], teams, nameOf, copy);
  const firstName = choices.find(({ id }) => id === first)?.name ?? "";
  const canSubmit = title.trim().length > 0 && !create.isPending;
  const whoHint = !first
    ? copy.nobodyHint
    : second
      ? copy.eachOne
      : isTeamChoice(first)
        ? copy.groupHint
        : null;
  const submitLabel = !first
    ? copy.createOpen
    : !second
      ? fill(copy.create, { name: firstName })
      : canLimit
        ? fill(copy.createMany, { count: asked.length })
        : copy.createPlain;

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
            label={create.isPending ? copy.creating : submitLabel}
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
          {personalTaskId && space ? (
            <Text style={[typography.small, { color: tokens.mutedForeground }]}>
              {fill(copy.personalSpace, { space })}
            </Text>
          ) : null}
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
              choices={choices}
              label={copy.who}
              multiple
              onClear={() => setAsked([])}
              onToggle={(id) =>
                setAsked((current) =>
                  current.includes(id) ? current.filter((other) => other !== id) : [...current, id],
                )
              }
              searchLabel={teams.length > 0 ? copy.findPersonOrGroup : copy.findPerson}
              selected={asked}
            />
            {whoHint ? (
              <Text style={[typography.small, { color: tokens.mutedForeground }]}>{whoHint}</Text>
            ) : null}
          </Field>
          {canHaveFirstDay(days, new Date()) && (days.startDate || addsFirstDay) ? (
            <Field label={copy.firstDay}>
              <NativeChoicePicker
                choices={firstDayChoices(new Date(), locale, t.tasks.oneDay, days)}
                label={copy.firstDay}
                onClear={() => setDays({ ...days, startDate: null })}
                onToggle={(day) =>
                  setDays(changeDays(days, { startDate: day === NO_DAY ? null : day }))
                }
                required
                selected={[days.startDate ?? NO_DAY]}
                startsOpen={addsFirstDay}
              />
            </Field>
          ) : null}
          <Field label={copy.day}>
            <NativeChoicePicker
              choices={dayChoices(new Date(), locale, t.tasks.noDay, days.dueDate)}
              label={copy.day}
              onClear={() => setDays({ dueDate: null, startDate: null })}
              onToggle={(day) =>
                setDays(changeDays(days, { dueDate: day === NO_DAY ? null : day }))
              }
              required
              selected={[days.dueDate ?? NO_DAY]}
            />
            {canHaveFirstDay(days, new Date()) && !days.startDate && !addsFirstDay ? (
              <Pressable
                accessibilityRole="button"
                hitSlop={mobile.hitSlop}
                onPress={() => setAddsFirstDay(true)}
                style={styles.more}
              >
                <Text style={[typography.small, { color: tokens.mutedForeground }]}>
                  {copy.addFirstDay}
                </Text>
              </Pressable>
            ) : null}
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
              {canLimit ? (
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
              ) : null}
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
