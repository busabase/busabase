"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { ReviewerVO } from "busabase-contract/domains/reviewers/types";
import { Button } from "kui/button";
import { UserRound, UsersRound } from "lucide-react";
import { useState } from "react";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { reviewerMessages, whyThisReviewer } from "../../../i18n/reviewers";
import { type Asked, PersonPicker } from "../../tasks/components/person-picker";
import { formatUserRefLabel } from "../helpers/format";
import { UserAvatar } from "./identity";
import { SidebarPanel } from "./primitives";

type Choice = { reviewer: string | null } | { team: string } | { take: true };

interface FieldProps {
  orpc: BusabaseQueryUtils;
  /** Only people who can open this can be asked. */
  content: { nodeId: string; name: string };
  reviewer: ReviewerVO;
  /** What going back to nobody in particular is called here; null when there is nothing to undo. */
  clearLabel: string | null;
  isPending: boolean;
  hasFailed: boolean;
  onChoose: (choice: Choice) => void;
}

function ReviewerField(props: FieldProps) {
  const { clearLabel, content, hasFailed, isPending, onChoose, orpc, reviewer } = props;
  const messages = useCoreI18n();
  const copy = reviewerMessages[useCoreLocale()];
  const [isChoosing, setIsChoosing] = useState(false);
  const { canChange, canTake, person, team } = reviewer;
  const why = whyThisReviewer(reviewer, copy);
  const choose = (choice: Choice) => {
    setIsChoosing(false);
    onChoose(choice);
  };
  const Nobody = team ? UsersRound : UserRound;
  return (
    <div className="grid gap-3" data-reviewer={(person ?? team)?.id ?? ""}>
      <div className="flex min-w-0 items-center gap-2.5">
        {person ? (
          <UserAvatar className="size-7" fallbackId={person.id} user={person} />
        ) : (
          <span
            aria-hidden
            className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
          >
            <Nobody className="size-3.5" />
          </span>
        )}
        <div className="min-w-0">
          <p className="truncate font-medium text-sm">
            {person ? formatUserRefLabel(person, person.id, messages) : (team?.name ?? copy.nobody)}
          </p>
          {why ? <p className="truncate text-muted-foreground text-xs">{why}</p> : null}
        </div>
      </div>
      {isChoosing ? (
        <PersonPicker
          content={{ ...content, recordId: null }}
          excludeIds={[(person ?? team)?.id]}
          onChange={([asked]: Asked[]) => {
            if (asked) {
              choose(asked.person ? { reviewer: asked.person.id } : { team: asked.team.id });
            }
          }}
          orpc={orpc}
          single
          startsOpen
          value={[]}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          {canTake ? (
            <Button
              disabled={isPending}
              onClick={() => choose({ take: true })}
              size="sm"
              type="button"
              variant="outline"
            >
              {copy.take}
            </Button>
          ) : null}
          {canChange ? (
            <Button
              disabled={isPending}
              onClick={() => setIsChoosing(true)}
              size="sm"
              type="button"
              variant="ghost"
            >
              {person || team ? copy.change : copy.ask}
            </Button>
          ) : null}
          {canChange && clearLabel ? (
            <Button
              disabled={isPending}
              onClick={() => choose({ reviewer: null })}
              size="sm"
              type="button"
              variant="ghost"
            >
              {clearLabel}
            </Button>
          ) : null}
        </div>
      )}
      {hasFailed ? (
        <p className="text-rejected-strong text-xs dark:text-rejected-soft" role="alert">
          {copy.failed}
        </p>
      ) : null}
    </div>
  );
}

/** Who a change waits for, on its page. */
export function ChangeReviewer({
  changeRequestId,
  orpc,
}: Pick<FieldProps, "orpc"> & { changeRequestId: string }) {
  const copy = reviewerMessages[useCoreLocale()];
  const queryClient = useQueryClient();
  const options = orpc.changeRequests.getReviewer.queryOptions({ input: { changeRequestId } });
  // A server from before reviewers has no answer; then there is nothing to show.
  const { data } = useQuery({ ...options, retry: false });
  const save = useMutation({
    mutationFn: (choice: Choice) =>
      orpc.changeRequests.setReviewer.call({ changeRequestId, ...choice }),
    onSuccess: async (reviewer) => {
      queryClient.setQueryData(options.queryKey, reviewer);
      await queryClient.invalidateQueries({ queryKey: orpc.waiting.key() });
    },
  });
  if (!data?.content) return null;
  return (
    <SidebarPanel title={copy.title}>
      <ReviewerField
        clearLabel={data.by === "asked" ? copy.backToDefault : null}
        content={{ nodeId: data.content.id, name: data.content.name }}
        hasFailed={save.isError}
        isPending={save.isPending}
        onChoose={(choice) => save.mutate(choice)}
        orpc={orpc}
        reviewer={data}
      />
    </SidebarPanel>
  );
}

/** Who reviews what is proposed in this content, in its settings. */
export function DefaultReviewer({ content, orpc }: Pick<FieldProps, "orpc" | "content">) {
  const copy = reviewerMessages[useCoreLocale()];
  const queryClient = useQueryClient();
  const { nodeId } = content;
  const options = orpc.nodes.getReviewer.queryOptions({ input: { nodeId } });
  const { data } = useQuery({ ...options, retry: false });
  const save = useMutation({
    mutationFn: (choice: Exclude<Choice, { take: true }>) =>
      orpc.nodes.setReviewer.call({ nodeId, ...choice }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.nodes.getReviewer.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.changeRequests.getReviewer.key() }),
        queryClient.invalidateQueries({ queryKey: orpc.waiting.key() }),
      ]);
    },
  });
  if (!data) return null;
  const isSetHere = data.from?.id === nodeId;
  return (
    <section className="grid gap-2">
      <p className="font-medium text-sm">{copy.defaultTitle}</p>
      <ReviewerField
        clearLabel={isSetHere ? copy.clearDefault : null}
        content={content}
        hasFailed={save.isError}
        isPending={save.isPending}
        onChoose={(choice) => {
          if (!("take" in choice)) save.mutate(choice);
        }}
        orpc={orpc}
        reviewer={isSetHere ? { ...data, from: null, by: null } : data}
      />
      <p className="text-muted-foreground text-xs">{copy.defaultHint}</p>
    </section>
  );
}
