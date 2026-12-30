import type { TeamChoiceVO } from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
import { fill, type NameOf } from "busabase-core/domains/tasks/utils/task-view";
import type { TaskMessages } from "busabase-core/i18n/tasks";
import { peopleChoices } from "./people-choices";

const TEAM = "team:";

/** Who can be asked: people first, then the groups of the space. */
export const askedChoices = (
  people: readonly UserRefVO[],
  teams: readonly TeamChoiceVO[],
  nameOf: NameOf,
  copy: TaskMessages,
  /** Whoever is in the task already. They come first. */
  joined: ReadonlySet<string> = new Set(),
) => [
  ...peopleChoices(people, nameOf)
    .map((choice) => (joined.has(choice.id) ? { ...choice, hint: copy.alreadyIn } : choice))
    .sort((a, b) => Number(joined.has(b.id)) - Number(joined.has(a.id))),
  ...teams.map(({ count, id, name }) => ({
    disabled: count === 0,
    hint: count === 0 ? copy.groupNobody : fill(copy.groupCount, { count }),
    id: `${TEAM}${id}`,
    name,
  })),
];

/** The chosen one the way the server wants it: a person, or a group. */
export const toAsked = (choiceId: string): { assignee: string } | { team: string } =>
  choiceId.startsWith(TEAM) ? { team: choiceId.slice(TEAM.length) } : { assignee: choiceId };

export const isTeamChoice = (choiceId: string): boolean => choiceId.startsWith(TEAM);
