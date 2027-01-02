import type { UserRefVO } from "busabase-contract/types";

// Private-use characters, which nobody types.
const START = "\uE010";
const END = "\uE011";
const PERSON = new RegExp(`${START}(\\d+):([^${END}]*)${END}`, "g");

/** The words as they are read, for whoever looks at the letters of a name. */
export const withoutMarks = (text: string): string => text.replace(PERSON, "$2");

export type TextPart = string | { name: string; person: UserRefVO };

/**
 * People named in a sentence that is put together as a text, found again in it:
 * every language has them in a place of its own.
 */
export const markPeople = (nameOf: (user: UserRefVO | null) => string) => {
  const people: UserRefVO[] = [];
  return {
    nameOf: (user: UserRefVO | null): string =>
      user
        ? `${START}${people.push(user) - 1}:${nameOf(user).replaceAll(END, "")}${END}`
        : nameOf(user),
    split: (text: string): TextPart[] => {
      const parts: TextPart[] = [];
      let cursor = 0;
      for (const match of text.matchAll(PERSON)) {
        const person = people[Number(match[1])];
        if (!person) continue;
        if (match.index > cursor) parts.push(text.slice(cursor, match.index));
        parts.push({ name: match[2] ?? "", person });
        cursor = match.index + match[0].length;
      }
      if (cursor < text.length) parts.push(text.slice(cursor));
      return parts;
    },
  };
};
