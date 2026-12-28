import type { UserRefVO } from "busabase-contract/types";
import type { NameOf } from "busabase-core/domains/tasks/utils/task-view";

/** People to pick from, by name. The address tells two with the same name apart. */
export const peopleChoices = (people: readonly UserRefVO[], nameOf: NameOf) =>
  people.map((person) => {
    const name = nameOf(person);
    return { hint: person.email === name ? null : person.email, id: person.id, name };
  });
