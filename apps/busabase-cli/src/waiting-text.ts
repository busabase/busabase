import type { WaitingItemVO, WaitingVO } from "busabase-contract/domains/waiting/types";

/**
 * `waiting list` as something to read. Its answer is three lists of nested
 * objects, which the generic view compacts to `needsYou  {count, items, …}`:
 * three lines, and nothing about who waits for what.
 */

const LISTS = ["needsYou", "youWaitFor", "answered"] as const;

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Told by its shape, like a node tree: `render` does not know which command ran. */
export const isWaiting = (value: unknown): value is WaitingVO =>
  isObject(value) &&
  LISTS.every((key) => {
    const list = value[key];
    return isObject(list) && typeof list.count === "number" && Array.isArray(list.items);
  });

/** On one line, so that nobody's words can pass for a line of ours. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

const pad = (part: number): string => String(part).padStart(2, "0");

/** Which day a moment is depends on where the reader is; a server without `endsAt` only says a day. */
const until = ({ dueAt, endsAt }: WaitingItemVO): string | null => {
  if (!endsAt) return dueAt && `due ${dueAt}`;
  const at = new Date(endsAt);
  return `ends ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
};

const itemLines = (item: WaitingItemVO): string[] => {
  const { amount, comment, from, place, space, text } = item;
  const facts = [
    `${item.kind} ${item.id}`,
    amount && `list them: change-requests query --waiting-id "${item.id}"`,
    comment && `on ${comment.subjectType} ${comment.subjectId}, reply to ${comment.discussionId}`,
    place,
    space && `in ${space.name} (${space.id})`,
    until(item),
  ];
  return [
    `- ${oneLine(item.what)}`,
    ...(from || text
      ? [`  ${[from?.name, text].filter(Boolean).map(String).map(oneLine).join(": ")}`]
      : []),
    `  ${facts.filter(Boolean).map(String).map(oneLine).join(" · ")}`,
    ...(item.agentMay ? [`  An agent may: ${oneLine(item.agentMay)}`] : []),
    ...(item.askFirst ? [`  Ask first: ${oneLine(item.askFirst)}`] : []),
    ...(item.url ? [`  ${item.url}`] : []),
  ];
};

const listLines = (title: string, { count, items }: WaitingVO["answered"]): string[] => [
  `${title}: ${count}${items.length < count ? ` (the first ${items.length} are below, --limit shows up to 50)` : ""}`,
  ...items.flatMap(itemLines),
];

export const waitingText = ({
  answered,
  incomplete,
  needsYou,
  openReviews,
  youWaitFor,
}: WaitingVO): string => {
  const elsewhere = needsYou.inOtherSpaces ?? [];
  return [
    listLines("Waiting for you", needsYou),
    ...(elsewhere.length > 0
      ? [
          [
            "Waiting for you in your other spaces, about:",
            ...elsewhere.map(({ count, id, name }) => `- ${oneLine(name)}: ${count} (${id})`),
            "  Read one: waiting list --space-id <id>",
          ],
        ]
      : []),
    listLines("You are waiting for", youWaitFor),
    listLines("Answered or finished", answered),
    ...(openReviews?.count
      ? [
          [
            `Changes nobody has been asked to review: ${openReviews.count}`,
            "  Not waiting for anybody in particular. List them: change-requests query --waiting-id unassigned",
          ],
        ]
      : []),
    ...(incomplete ? [["Part of this could not be read just now. There may be more."]] : []),
  ]
    .map((lines) => lines.join("\n"))
    .join("\n\n");
};
