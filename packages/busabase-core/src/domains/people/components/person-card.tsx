"use client";

import type { UserRefVO } from "busabase-contract/types";
import { Button } from "kui/button";
import { Skeleton } from "kui/skeleton";
import { SPALink as Link } from "openlib/ui/dashboard";
import { useCoreI18n } from "../../../i18n";
import { UserAvatar } from "../../dashboard/components/identity";
import { formatUserRefLabel } from "../../dashboard/helpers/format";
import { useOpenTaskCount, usePeopleCopy, usePerson } from "../hooks/use-person";
import { describeOpenTasks, describePlace } from "../utils/describe-person";
import { type PersonRef, personHref, toUserRef } from "../utils/person-ref";
import { type IdentityCards, useIdentityCards } from "./identity-cards";
import { IdentityCard } from "./identity-hover";

/** Not for somebody who left, and not for the viewer themself. */
export function AskButton({ person }: { person: UserRefVO }) {
  const copy = usePeopleCopy();
  const cards = useIdentityCards();
  if (!cards || person.formerMember || person.id === cards.viewerId) return null;
  return (
    <Button onClick={() => cards.ask(person)} size="sm" type="button">
      {copy.ask}
    </Button>
  );
}

/** Who somebody is, in one look. */
export function PersonCard({ cards, person }: { cards: IdentityCards; person: PersonRef }) {
  const messages = useCoreI18n();
  const copy = usePeopleCopy();
  const isHere = !person.formerMember;
  const { data, isLoading } = usePerson(cards.orpc, person.id, isHere);
  const user = toUserRef({ ...person, ...data });
  const openTasks = useOpenTaskCount(cards.orpc, person.id, isHere);
  const place = describePlace(user.formerMember ? user : { ...user, groups: data?.groups }, copy);
  return (
    <IdentityCard
      actions={
        <>
          <AskButton person={user} />
          <Button asChild size="sm" variant="outline">
            <Link href={personHref(person.id)}>{copy.details}</Link>
          </Button>
        </>
      }
      face={<UserAvatar className="size-10 text-sm!" fallbackId={person.id} user={user} />}
      name={formatUserRefLabel(user, person.id, messages)}
    >
      {isLoading ? (
        // As tall as what comes, so that the card does not jump under the pointer.
        <>
          <Skeleton className="my-1 h-3 w-36" />
          <Skeleton className="my-1 h-3 w-20" />
        </>
      ) : (
        <>
          {place ? <p className="break-words">{place}</p> : null}
          {openTasks === undefined || user.formerMember ? null : (
            <p>{describeOpenTasks(openTasks, copy)}</p>
          )}
        </>
      )}
    </IdentityCard>
  );
}
