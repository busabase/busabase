import type { UserRefVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import { fill } from "../../tasks/utils/task-view";
import { markPeople, withoutMarks } from "./people-in-text";

const person = (id: string, name: string): UserRefVO => ({ id, name, email: null, image: null });
const LIN = person("1", "Lin");
const MEI = person("2", "美玲");
const nameOf = (user: UserRefVO | null) => user?.name ?? "Somebody";

describe("people in a sentence", () => {
  it("finds them again in the order the language has them", () => {
    const people = markPeople(nameOf);
    const params = { who: people.nameOf(LIN), to: people.nameOf(MEI) };
    expect(people.split(fill("{to} got it from {who}", params))).toEqual([
      { name: "美玲", person: MEI },
      " got it from ",
      { name: "Lin", person: LIN },
    ]);
  });

  it("keeps the space a Latin name needs in Chinese", () => {
    const people = markPeople(nameOf);
    const say = (user: UserRefVO) =>
      withoutMarks(fill("交给{who}办", { who: people.nameOf(user) }));
    expect([say(LIN), say(MEI)]).toEqual(["交给 Lin 办", "交给美玲办"]);
  });

  it("leaves words alone when nobody is known", () => {
    const people = markPeople(nameOf);
    expect(people.split(`${people.nameOf(null)} did it`)).toEqual(["Somebody did it"]);
  });
});
