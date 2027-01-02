"use client";

import type { UserRefVO } from "busabase-contract/types";
import type { ReactNode } from "react";
import { useCoreI18n } from "../../../i18n";
import { UserAvatar } from "../../dashboard/components/identity";
import { formatUserRefLabel } from "../../dashboard/helpers/format";
import type { TextPart } from "../utils/people-in-text";
import { isSomebody, type PersonRef, personHref } from "../utils/person-ref";
import { useIdentityCards } from "./identity-cards";
import { IdentityHover, type IdentityHoverProps } from "./identity-hover";
import { PersonCard } from "./person-card";

type Look = Pick<IdentityHoverProps, "className" | "isRepeated" | "within">;

interface PersonProps extends Look {
  fallbackId?: string | null;
  user: UserRefVO | null | undefined;
}

/** Whatever stands for a person: a name, a face or both. Only words when nobody is behind it. */
export function PersonLink({
  children,
  className,
  person,
  ...look
}: Look & { children: ReactNode; person: PersonRef | null | undefined }) {
  const cards = useIdentityCards();
  if (!cards || !isSomebody(person)) {
    return (
      <span className={className} title={typeof children === "string" ? children : undefined}>
        {children}
      </span>
    );
  }
  return (
    <IdentityHover
      card={<PersonCard cards={cards} person={person} />}
      className={className}
      href={personHref(person.id)}
      {...look}
    >
      {children}
    </IdentityHover>
  );
}

/** Somebody's name. */
export function PersonName({ className = "font-medium", fallbackId, user, within }: PersonProps) {
  const label = formatUserRefLabel(user, fallbackId, useCoreI18n());
  return (
    <PersonLink
      className={`min-w-0 truncate underline-offset-2 [a&]:hover:underline ${className}`}
      person={user}
      within={within}
    >
      {label}
    </PersonLink>
  );
}

/** Somebody's face. The keyboard skips it: their name is beside it or one step away. */
export function PersonFace({ className, fallbackId, user, within }: PersonProps) {
  return (
    <PersonLink
      className="inline-flex shrink-0 rounded-full"
      isRepeated
      person={user}
      within={within}
    >
      <UserAvatar className={className} fallbackId={fallbackId ?? user?.id} user={user} />
    </PersonLink>
  );
}

/** A sentence about people. `markPeople` put them into it. */
export function PeopleInText({
  parts,
  within,
}: Pick<Look, "within"> & { parts: readonly TextPart[] }) {
  return parts.map((part, index) =>
    typeof part === "string" ? (
      part
    ) : (
      <PersonLink
        className="underline-offset-2 [a&]:hover:underline"
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one sentence never move.
        key={index}
        person={part.person}
        within={within}
      >
        {part.name}
      </PersonLink>
    ),
  );
}
