"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { TaskPlaceVO, TeamChoiceVO } from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
import { Button } from "kui/button";
import { Input } from "kui/input";
import { Popover, PopoverContent, PopoverTrigger } from "kui/popover";
import { UserRoundPlus, UsersRound, X } from "lucide-react";
import { useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { UserAvatar } from "../../dashboard/components/identity";
import { useTaskCopy } from "../hooks/use-task-copy";
import { fill } from "../utils/task-view";

/** What it is about. A record is enough by itself. */
export type TaskContent = Pick<TaskPlaceVO, "recordId" | "name"> & { nodeId?: string };

/** Who is asked: one person, or a group of which whoever is first has it. */
export type Asked = { person: UserRefVO; team?: never } | { team: TeamChoiceVO; person?: never };

const idOf = ({ person, team }: Asked): string => (person ?? team).id;

interface Props {
  orpc: BusabaseQueryUtils;
  /** Only people who can open this can be asked about it. */
  content: TaskContent | null;
  value: readonly Asked[];
  onChange: (asked: Asked[]) => void;
  /** Whoever has the task already, or is handing it on. */
  excludeIds?: readonly (string | undefined)[];
  /** Whoever is in the task already. They come first. */
  joined?: readonly UserRefVO[];
  /** Choosing somebody replaces whoever was chosen. */
  single?: boolean;
  /** Choosing somebody is the first thing to do here. */
  startsOpen?: boolean;
}

function usePeople(orpc: BusabaseQueryUtils, content: TaskContent | null) {
  const everybody = useQuery({ ...orpc.spaces.members.queryOptions(), enabled: !content });
  const allowed = useQuery({
    ...orpc.comments.mentionable.queryOptions({
      input: {
        subjectId: content?.recordId ?? content?.nodeId ?? "",
        subjectType: content?.recordId ? "record" : "node",
      },
    }),
    enabled: content !== null,
  });
  return content ? allowed : everybody;
}

const useTeams = (orpc: BusabaseQueryUtils, content: TaskContent | null): TeamChoiceVO[] =>
  useQuery({
    ...orpc.spaces.teams.queryOptions({
      input: { nodeId: content?.nodeId, recordId: content?.recordId },
    }),
    // Most spaces have no groups. Without them people can still be asked.
    retry: false,
  }).data ?? [];

export function AskedAvatar({
  asked: { person, team },
  className,
}: {
  asked: Asked;
  className: string;
}) {
  if (person) return <UserAvatar className={className} fallbackId={person.id} user={person} />;
  return (
    <span
      aria-hidden
      className={`flex shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground ${className}`}
      data-group={team.id}
    >
      <UsersRound className="size-3/5" />
    </span>
  );
}

export function PersonPicker({
  content,
  excludeIds = [],
  joined = [],
  onChange,
  orpc,
  single = false,
  startsOpen = false,
  value,
}: Props) {
  const messages = useCoreI18n();
  const { copy, nameOf } = useTaskCopy();
  const [open, setOpen] = useState(startsOpen);
  const [query, setQuery] = useState("");
  const people = usePeople(orpc, content);
  const teams = useTeams(orpc, content);
  const wanted = query.trim().toLowerCase();
  const isFree = (choice: Asked) =>
    !excludeIds.includes(idOf(choice)) && !value.some((asked) => idOf(asked) === idOf(choice));
  const nameOfAsked = ({ person, team }: Asked) => (person ? nameOf(person) : team.name);
  const isIn = (person: UserRefVO) => joined.some(({ id }) => id === person.id);
  const choices: Asked[] = [
    ...(people.data ?? [])
      .filter((person) =>
        `${person.name ?? ""} ${person.email ?? ""}`.toLowerCase().includes(wanted),
      )
      .sort((a, b) => Number(isIn(b)) - Number(isIn(a)))
      .map((person) => ({ person })),
    ...teams.filter(({ name }) => name.toLowerCase().includes(wanted)).map((team) => ({ team })),
  ].filter(isFree);
  const isUseless = ({ team }: Asked) => team?.count === 0;
  const findLabel = teams.length > 0 ? copy.findPersonOrGroup : copy.findPerson;
  const choose = (choice: Asked) => {
    onChange(single ? [choice] : [...value, choice]);
    setQuery("");
    setOpen(false);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5" data-person-picker="">
      {value.map((asked) => (
        <span
          className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-muted/40 py-0.5 pr-1.5 pl-0.5 text-sm"
          key={idOf(asked)}
          title={asked.person?.email ?? undefined}
        >
          <AskedAvatar asked={asked} className="size-5" />
          <span className="min-w-0 truncate">{nameOfAsked(asked)}</span>
          <button
            aria-label={fill(copy.removePerson, { name: nameOfAsked(asked) })}
            className="rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={() => onChange(value.filter((other) => idOf(other) !== idOf(asked)))}
            type="button"
          >
            <X aria-hidden size={12} />
          </button>
        </span>
      ))}
      {/* Modal, or its list cannot be scrolled from inside a dialog. */}
      <Popover modal onOpenChange={setOpen} open={open}>
        <PopoverTrigger asChild>
          <Button size="sm" type="button" variant="outline">
            <UserRoundPlus className="size-3.5" />
            {value.length > 0 && !single
              ? copy.addAnother
              : teams.length > 0
                ? copy.addPersonOrGroup
                : copy.addPerson}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 max-w-[80vw] p-2">
          <Input
            aria-label={findLabel}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              const [first] = choices;
              if (event.key !== "Enter" || event.nativeEvent.isComposing || !first) return;
              event.preventDefault();
              if (!isUseless(first)) choose(first);
            }}
            placeholder={findLabel}
            value={query}
          />
          <div className="mt-1 max-h-52 overflow-y-auto">
            {people.isPending ? (
              <p className="p-2 text-muted-foreground text-xs">{messages.common.loading}</p>
            ) : people.isError ? (
              <p className="p-2 text-muted-foreground text-xs">{messages.base.membersLoadFailed}</p>
            ) : choices.length === 0 ? (
              <p className="p-2 text-muted-foreground text-xs">
                {content?.name ? fill(copy.noPersonHere, { place: content.name }) : copy.noPerson}
              </p>
            ) : (
              choices.map((choice) => {
                const { person, team } = choice;
                const about = team
                  ? isUseless(choice)
                    ? copy.groupNobody
                    : fill(copy.groupCount, { count: team.count })
                  : isIn(person)
                    ? copy.alreadyIn
                    : person.name
                      ? person.email
                      : null;
                return (
                  <button
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent disabled:pointer-events-none disabled:opacity-60"
                    disabled={isUseless(choice)}
                    key={idOf(choice)}
                    onClick={() => choose(choice)}
                    type="button"
                  >
                    <AskedAvatar asked={choice} className="size-6" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{nameOfAsked(choice)}</span>
                      {about ? (
                        <span className="block truncate text-muted-foreground text-xs">
                          {about}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
