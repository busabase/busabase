import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReviewerVO } from "busabase-contract/domains/reviewers/types";
import { fill } from "busabase-core/domains/tasks/utils/task-view";
import { reviewerMessages, whyThisReviewer } from "busabase-core/i18n/reviewers";
import { UserRound, UsersRound } from "lucide-react-native";
import { useState } from "react";
import { Text } from "react-native";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import {
  NativeActionBar,
  NativeBottomSheet,
  NativeChoiceList,
  NativeInlineError,
  NativeLoadingState,
  NativeRow,
  NativeSection,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { PersonName } from "~/domains/people/components/PersonName";
import { useTaskCopy } from "~/domains/tasks/hooks/use-task-copy";
import { useTaskPeople, useTaskTeams } from "~/domains/tasks/hooks/use-tasks";
import { askedChoices, toAsked } from "~/domains/tasks/utils/asked-choices";
import { useI18n } from "~/i18n";
import { typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

type Choice = { take: true } | { reviewer: string | null } | { team: string };

const toChoice = (id: string): Choice => {
  const asked = toAsked(id);
  return "team" in asked ? asked : { reviewer: asked.assignee };
};

/** Who a change waits for, and the ways to change that. */
export function ReviewerSection({ changeRequestId }: { changeRequestId: string }) {
  const { t } = useI18n();
  const tokens = useTokens();
  const buda = useBusabaseOrpc();
  const queryClient = useQueryClient();
  const { copy: taskCopy, locale, nameOf, whyFailed } = useTaskCopy();
  const copy = reviewerMessages[locale];
  const [isChoosing, setIsChoosing] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const options = buda?.orpc.changeRequests.getReviewer.queryOptions({
    input: { changeRequestId },
  });
  // A server from before reviewers has no answer; then there is nothing to show.
  const { data } = useQuery<ReviewerVO>(
    options
      ? { ...options, retry: false }
      : { queryKey: ["no-connection", "reviewer"], queryFn: skipToken },
  );
  const content = { nodeId: data?.content?.id };
  const people = useTaskPeople(content, isChoosing);
  const teams = useTaskTeams(content, isChoosing);
  const close = () => {
    setIsChoosing(false);
    setChosen(null);
  };
  const save = useMutation({
    mutationFn: async (choice: Choice) => {
      if (!buda) throw new Error("Not connected");
      return buda.client.changeRequests.setReviewer({ changeRequestId, ...choice });
    },
    onSuccess: (reviewer) => {
      close();
      if (!buda || !options) return;
      queryClient.setQueryData(options.queryKey, reviewer);
      void queryClient.invalidateQueries({ queryKey: buda.orpc.waiting.key() });
      void queryClient.invalidateQueries({ queryKey: [buda.scopeKey, "inbox"] });
    },
  });
  if (!data?.content) return null;

  const { by, canChange, canTake, person, team } = data;
  const Face = team && !person ? UsersRound : UserRound;
  const choices = askedChoices(
    (people.data ?? []).filter(({ id }) => id !== person?.id),
    teams.filter(({ id }) => id !== team?.id),
    nameOf,
    taskCopy,
  );
  const failed = save.error ? (
    <NativeInlineError message={whyFailed(save.error, copy.failed)} onReset={() => save.reset()} />
  ) : null;
  return (
    <NativeSection title={copy.title}>
      <NativeRow
        last={!canChange && !canTake}
        leading={<Face color={tokens.mutedForeground} size={18} />}
        subtitle={whyThisReviewer(data, copy) ?? undefined}
        title={person ? <PersonName user={person} /> : (team?.name ?? copy.nobody)}
      />
      {canTake ? (
        <NativeRow
          disabled={save.isPending}
          last={!canChange}
          onPress={() => save.mutate({ take: true })}
          title={copy.take}
        />
      ) : null}
      {canChange ? (
        <NativeRow
          disabled={save.isPending}
          last={by !== "asked"}
          onPress={() => setIsChoosing(true)}
          title={person || team ? copy.change : copy.ask}
        />
      ) : null}
      {canChange && by === "asked" ? (
        <NativeRow
          disabled={save.isPending}
          last
          onPress={() => save.mutate({ reviewer: null })}
          title={copy.backToDefault}
        />
      ) : null}
      {isChoosing ? null : failed}
      <NativeBottomSheet
        footer={
          <NativeActionBar>
            {failed}
            <Button
              disabled={!chosen || save.isPending}
              fullWidth
              label={copy.ask}
              loading={save.isPending}
              onPress={() => chosen && save.mutate(toChoice(chosen))}
            />
          </NativeActionBar>
        }
        maxHeight="85%"
        onClose={() => {
          if (!save.isPending) close();
        }}
        showCloseButton
        title={copy.ask}
        visible={isChoosing}
      >
        {people.isPending ? (
          <NativeLoadingState label={t.common.loading} />
        ) : people.isError ? (
          <NativeInlineError message={whyFailed(people.error)} />
        ) : choices.length === 0 ? (
          <Text style={[typography.body, { color: tokens.mutedForeground }]}>
            {fill(taskCopy.noPersonHere, { place: data.content.name })}
          </Text>
        ) : (
          <NativeChoiceList
            choices={choices}
            onToggle={setChosen}
            searchLabel={teams.length > 0 ? taskCopy.findPersonOrGroup : taskCopy.findPerson}
            selected={chosen ? [chosen] : []}
          />
        )}
      </NativeBottomSheet>
    </NativeSection>
  );
}
