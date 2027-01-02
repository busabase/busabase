import type { PersonVO } from "busabase-contract/domains/people/types";
import type { PeopleMessages } from "../../../i18n/people";
import { fill } from "../../tasks/utils/task-view";

/** Their role and groups in one line, or that they left. */
export const describePlace = (
  { formerMember, groups = [], role }: Partial<Pick<PersonVO, "formerMember" | "groups" | "role">>,
  copy: PeopleMessages,
): string => {
  if (formerMember) return copy.left;
  const roles: Record<string, string> = {
    admin: copy.roleAdmin,
    member: copy.roleMember,
    owner: copy.roleOwner,
  };
  return [role && (roles[role] ?? role), ...groups.map(({ name }) => name)]
    .filter(Boolean)
    .join(" · ");
};

export const describeOpenTasks = (count: number, copy: PeopleMessages): string =>
  count > 0 ? fill(copy.openTasks, { count }) : copy.noTasks;

/** What they have to do, as far as the viewer may see it. */
export const openTasksOf = (id: string) =>
  ({ person: id, status: "open", view: "assigned" }) as const;
