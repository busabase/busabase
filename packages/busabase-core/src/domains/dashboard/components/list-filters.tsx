"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import { Input } from "kui/input";
import { Popover, PopoverContent, PopoverTrigger } from "kui/popover";
import { Check, ChevronDown, SearchX, UserRound, X } from "lucide-react";
import { type ComponentProps, type ReactNode, useState } from "react";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { listFilterMessages } from "../../../i18n/list-filters";
import { formatUserRefLabel } from "../helpers/format";
import { UserAvatar } from "./identity";
import { EmptyState } from "./primitives";

export const useFilterCopy = () => listFilterMessages[useCoreLocale()];

function FilterButton({
  children,
  isActive,
  ...button
}: ComponentProps<"button"> & { isActive: boolean }) {
  return (
    <button
      className={`inline-flex h-8 min-w-0 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors hover:bg-accent/60 hover:text-foreground ${
        isActive
          ? "border-border bg-muted/70 font-medium text-foreground"
          : "border-border/70 text-muted-foreground"
      }`}
      type="button"
      {...button}
    >
      {children}
      <ChevronDown aria-hidden className="shrink-0 opacity-60" size={13} />
    </button>
  );
}

/** One of the people in the space, or null for everybody. */
export function PersonFilter({
  onChange,
  orpc,
  value,
}: {
  onChange: (personId: string | null) => void;
  orpc: BusabaseQueryUtils;
  value: string | null;
}) {
  const messages = useCoreI18n();
  const copy = useFilterCopy();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { data: people = [] } = useQuery(orpc.spaces.members.queryOptions());
  // Alone in a space there is nobody to choose.
  if (people.length < 2 && !value) return null;
  // Somebody who has left is not among them; what they did still is.
  const chosen = people.find(({ id }) => id === value) ?? null;
  const wanted = query.trim().toLowerCase();
  const found = people.filter(({ email, name }) =>
    `${name ?? ""} ${email ?? ""}`.toLowerCase().includes(wanted),
  );
  const choose = (personId: string | null) => {
    onChange(personId);
    setOpen(false);
  };
  const option = "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent";
  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        setQuery("");
      }}
      open={open}
    >
      <PopoverTrigger asChild>
        <FilterButton data-filter="person" isActive={value !== null}>
          {value ? (
            <>
              <UserAvatar className="size-5" fallbackId={value} user={chosen} />
              <span className="sr-only">{copy.person}:</span>
              <span className="max-w-32 truncate max-sm:max-w-20">
                {formatUserRefLabel(chosen, value, messages)}
              </span>
            </>
          ) : (
            <>
              <UserRound aria-hidden className="shrink-0" size={14} />
              {copy.person}
            </>
          )}
        </FilterButton>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 max-w-[80vw] p-2">
        <Input
          aria-label={copy.findPerson}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing || !wanted || !found[0]) {
              return;
            }
            event.preventDefault();
            choose(found[0].id);
          }}
          placeholder={copy.findPerson}
          value={query}
        />
        <div className="mt-1 max-h-64 overflow-y-auto">
          {wanted ? null : (
            <button
              aria-pressed={value === null}
              className={option}
              onClick={() => choose(null)}
              type="button"
            >
              <span className="flex-1 text-sm">{copy.everybody}</span>
              {value === null ? <Check aria-hidden size={14} /> : null}
            </button>
          )}
          {found.map((person) => (
            <button
              aria-pressed={person.id === value}
              className={option}
              data-person={person.id}
              key={person.id}
              onClick={() => choose(person.id)}
              type="button"
            >
              <UserAvatar className="size-6" fallbackId={person.id} user={person} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">
                  {formatUserRefLabel(person, person.id, messages)}
                </span>
                {person.name && person.email ? (
                  <span className="block truncate text-muted-foreground text-xs">
                    {person.email}
                  </span>
                ) : null}
              </span>
              {person.id === value ? <Check aria-hidden size={14} /> : null}
            </button>
          ))}
          {found.length === 0 ? (
            <p className="p-2 text-muted-foreground text-xs">{copy.noPerson}</p>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** One of a few, or null for all of them. */
export function ChoiceFilter<Key extends string>({
  all,
  label,
  name,
  onChange,
  options,
  value,
}: {
  /** What null is called. */
  all: string;
  label: string;
  name: string;
  onChange: (value: Key | null) => void;
  options: readonly { key: Key; label: string }[];
  value: Key | null;
}) {
  const chosen = options.find(({ key }) => key === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FilterButton data-filter={name} isActive={Boolean(chosen)}>
          {chosen ? <span className="sr-only">{label}:</span> : null}
          {chosen?.label ?? label}
        </FilterButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup
          onValueChange={(next) => onChange(options.find(({ key }) => key === next)?.key ?? null)}
          value={value ?? ""}
        >
          <DropdownMenuRadioItem value="">{all}</DropdownMenuRadioItem>
          {options.map(({ key, label: words }) => (
            <DropdownMenuRadioItem data-option={key} key={key} value={key}>
              {words}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function FilterBar({
  children,
  onClear,
}: {
  children: ReactNode;
  /** Only while something is chosen. */
  onClear: (() => void) | null;
}) {
  const copy = useFilterCopy();
  return (
    <fieldset className="flex min-w-0 flex-wrap items-center gap-2" data-testid="list-filters">
      <legend className="sr-only">{copy.label}</legend>
      {children}
      {onClear ? (
        <button
          className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-muted-foreground text-xs transition-colors hover:text-foreground"
          data-filter="clear"
          onClick={onClear}
          type="button"
        >
          <X aria-hidden size={13} />
          {copy.clear}
        </button>
      ) : null}
    </fieldset>
  );
}

/** Not "nothing here yet": there is, only not under these filters. */
export function NothingMatches({ onClear }: { onClear: () => void }) {
  const copy = useFilterCopy();
  return (
    <EmptyState
      action={
        <button
          className="inline-flex h-8 items-center rounded-md border border-border/70 px-3 font-medium text-xs transition-colors hover:bg-accent"
          onClick={onClear}
          type="button"
        >
          {copy.clear}
        </button>
      }
      body={copy.noMatchBody}
      icon={SearchX}
      title={copy.noMatch}
    />
  );
}
