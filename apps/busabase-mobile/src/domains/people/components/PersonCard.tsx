import { describeOpenTasks, describePlace } from "busabase-core/domains/people/describe-person";
import { type PersonRef, toUserRef } from "busabase-core/domains/people/person-ref";
import { type Href, useRouter } from "expo-router";
import { isMissingRouteError } from "~/api/mobile-api-compat";
import { usePeopleCopy } from "../hooks/use-people-copy";
import { useOpenTaskCount, usePerson, useViewerId } from "../hooks/use-person";
import { IdentityCard } from "./IdentityCard";
import { PersonAvatar } from "./PersonAvatar";

/** A new task for them. */
export const askHref = (id: string): Href => ({ pathname: "/tasks/new", params: { assignee: id } });

/** Who somebody is, in one look. */
export function PersonCard({ onClose, person }: { onClose: () => void; person: PersonRef }) {
  const router = useRouter();
  const { copy, nameOf } = usePeopleCopy();
  const viewerId = useViewerId();
  const isHere = !person.formerMember;
  const { data, error } = usePerson(person.id, isHere);
  const openTasks = useOpenTaskCount(person.id, isHere);
  const user = toUserRef({ ...person, ...data });
  const name = nameOf(user);
  const go = (href: Href) => {
    onClose();
    router.push(href);
  };
  return (
    <IdentityCard
      actions={[
        !user.formerMember &&
          user.id !== viewerId && { label: copy.ask, onPress: () => go(askHref(user.id)) },
        // A server from before this page cannot fill it.
        !isMissingRouteError(error) && {
          label: copy.details,
          onPress: () => go({ pathname: "/members/[id]", params: { id: user.id } }),
        },
      ]}
      face={<PersonAvatar label={name} size={48} user={user} />}
      lines={[
        describePlace(user.formerMember ? user : { ...user, groups: data?.groups }, copy),
        openTasks !== undefined && !user.formerMember && describeOpenTasks(openTasks, copy),
      ]}
      name={name}
    />
  );
}
