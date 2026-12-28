"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { TaskPlaceVO } from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
import { Button } from "kui/button";
import { Input } from "kui/input";
import { Popover, PopoverContent, PopoverTrigger } from "kui/popover";
import { UserRoundPlus, X } from "lucide-react";
import { useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { UserAvatar } from "../../dashboard/components/identity";
import { useTaskCopy } from "../hooks/use-task-copy";
import { fill } from "../utils/task-view";

export type TaskContent = Pick<TaskPlaceVO, "nodeId" | "recordId" | "name">;

interface Props {
  orpc: BusabaseQueryUtils;
  /** Only people who can open this can be asked about it. */
  content: TaskContent | null;
  value: readonly UserRefVO[];
  onChange: (people: UserRefVO[]) => void;
  /** Somebody who has the task already. */
  excludeId?: string;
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

export function PersonPicker({
  content,
  excludeId,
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
  const wanted = query.trim().toLowerCase();
  const choices = (people.data ?? []).filter(
    (person) =>
      person.id !== excludeId &&
      !value.some(({ id }) => id === person.id) &&
      `${person.name ?? ""} ${person.email ?? ""}`.toLowerCase().includes(wanted),
  );
  const choose = (person: UserRefVO) => {
    onChange(single ? [person] : [...value, person]);
    setQuery("");
    setOpen(false);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5" data-person-picker="">
      {value.map((person) => (
        <span
          className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-muted/40 py-0.5 pr-1.5 pl-0.5 text-sm"
          key={person.id}
          title={person.email ?? undefined}
        >
          <UserAvatar className="size-5" fallbackId={person.id} user={person} />
          <span className="min-w-0 truncate">{nameOf(person)}</span>
          <button
            aria-label={fill(copy.removePerson, { name: nameOf(person) })}
            className="rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={() => onChange(value.filter(({ id }) => id !== person.id))}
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
            {value.length > 0 && !single ? copy.addAnother : copy.addPerson}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 max-w-[80vw] p-2">
          <Input
            aria-label={copy.findPerson}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              const [first] = choices;
              if (event.key !== "Enter" || event.nativeEvent.isComposing || !first) return;
              event.preventDefault();
              choose(first);
            }}
            placeholder={copy.findPerson}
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
              choices.map((person) => (
                <button
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent"
                  key={person.id}
                  onClick={() => choose(person)}
                  type="button"
                >
                  <UserAvatar className="size-6" fallbackId={person.id} user={person} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{nameOf(person)}</span>
                    {person.name && person.email ? (
                      <span className="block truncate text-muted-foreground text-xs">
                        {person.email}
                      </span>
                    ) : null}
                  </span>
                </button>
              ))
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
