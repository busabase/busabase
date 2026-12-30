import { taskMessages } from "busabase-core/i18n/tasks";
import { describe, expect, it } from "vitest";
import { askedChoices, isTeamChoice, toAsked } from "./asked-choices";

const people = [{ email: "mia@shop.test", id: "u1", image: null, name: "Mia", role: null }];
const teams = [
  { count: 3, id: "t1", name: "Display" },
  { count: 0, id: "t2", name: "Finance" },
];

describe("who can be asked on the phone", () => {
  it("lists people, then groups, and says why a group cannot be chosen", () => {
    const choices = askedChoices(people, teams, (user) => user?.name ?? "", taskMessages.en);
    expect(choices.map(({ name }) => name)).toEqual(["Mia", "Display", "Finance"]);
    expect(choices[1]).toMatchObject({ disabled: false, hint: "Group, 3 people" });
    expect(choices[2]).toMatchObject({
      disabled: true,
      hint: "Nobody in this group can open it",
    });
  });

  it("puts whoever is in the task already on top, and says so", () => {
    const zoe = { email: "zoe@shop.test", id: "u2", image: null, name: "Zoe", role: null };
    const joined = new Set(["u2"]);
    const nameOf = (user: { name?: string | null } | null) => user?.name ?? "";
    const choices = askedChoices([...people, zoe], [], nameOf, taskMessages.en, joined);
    expect(choices.map(({ hint, name }) => [name, hint])).toEqual([
      ["Zoe", "In it already"],
      ["Mia", "mia@shop.test"],
    ]);
  });

  it("asks the person or the group that was chosen", () => {
    const [mia, display] = askedChoices(people, teams, () => "", taskMessages.en);
    expect(toAsked(mia?.id ?? "")).toEqual({ assignee: "u1" });
    expect(toAsked(display?.id ?? "")).toEqual({ team: "t1" });
    expect([mia, display].map((choice) => isTeamChoice(choice?.id ?? ""))).toEqual([false, true]);
  });
});
