import type { UserRefVO } from "busabase-contract/types";

/** What is known about somebody where their name stands. The card asks for the rest. */
export type PersonRef = Pick<UserRefVO, "id" | "name"> & Partial<UserRefVO>;

/** Not somebody: what a local workspace writes down when an agent or a script did it. */
const NOT_PEOPLE = new Set(["agent", "producer"]);

/** Whether there is a person behind it. An id that nobody could name has no page. */
export const isSomebody = (user: PersonRef | null | undefined): user is PersonRef =>
  Boolean(user?.name?.trim() || user?.email?.trim()) && !NOT_PEOPLE.has(user?.id ?? "");

export const personHref = (id: string): string => `/members/${encodeURIComponent(id)}`;

const PERSON_PATH = /^\/members\/([^/]+)$/;

/** Whose page an address is, or null. */
export const readPersonPath = (path: string): string | null => {
  const id = PERSON_PATH.exec(path)?.[1];
  return id ? decodeURIComponent(id) : null;
};

export const toUserRef = (person: PersonRef): UserRefVO => ({
  email: null,
  image: null,
  ...person,
});
