import type { UserRefVO } from "busabase-contract/types";
import { fmt } from "../../../i18n/fmt";
import type { CoreI18nMessages } from "../../../i18n/messages";

const fieldValueToString = (value: unknown) => {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  return JSON.stringify(value, null, 2);
};

// Number-field display formatter. Currency-formatted only when the field opts in
// via `options.number.format === "currency"`; plain number fields are unchanged.
const formatNumberField = (
  value: unknown,
  options?: { format?: "plain" | "currency"; currency?: string; locale?: string },
) => {
  if (value === null || value === undefined || value === "") {
    return "";
  }
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) {
    return fieldValueToString(value);
  }
  if (options?.format === "currency") {
    return new Intl.NumberFormat(options.locale, {
      style: "currency",
      currency: options.currency ?? "USD",
    }).format(num);
  }
  return fieldValueToString(value);
};

const shortIdentifier = (value: string | null | undefined) => value?.slice(0, 10) ?? "none";

const formatListTime = (value: string, locale: Intl.LocalesArgument) =>
  new Date(value).toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
  });

/**
 * The activity feed's own timestamp. Unlike `formatListTime` (date only) it
 * keeps the clock time down to the second: an activity row is a log entry, and
 * "Jul 30" alone cannot tell two events of the same day apart.
 *
 * The year appears only when the event did NOT happen in the current calendar
 * year — the rule Gmail, X and `ls -l` all follow, so the common case keeps the
 * column narrow. Calendar year rather than "older than 365 days" is deliberate:
 * a rolling window prints a February 2026 event as a bare "Feb 10" when it is
 * read in January 2027, and every reader takes that for *this* year.
 *
 * `now` is injectable so the rule can be tested without waiting for New Year.
 */
const formatListDateTime = (
  value: string,
  locale: Intl.LocalesArgument,
  now: Date = new Date(),
) => {
  const date = new Date(value);
  return date.toLocaleString(locale, {
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
};

/** When somebody said or did something: to the minute, with the year only when it is another one. */
const formatMoment = (value: string, locale: Intl.LocalesArgument, now: Date = new Date()) => {
  const date = new Date(value);
  return date.toLocaleString(locale, {
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
};

const formatDetailTime = (value: string, locale: Intl.LocalesArgument) =>
  new Date(value).toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

const formatFullTime = (value: string, locale: Intl.LocalesArgument) =>
  new Date(value).toLocaleString(locale);

/**
 * "2 days ago" / "yesterday" / "3 months ago", in the reader's locale, via
 * `Intl.RelativeTimeFormat` (no catalog strings needed). Picks the largest
 * unit that is at least 1; anything under a minute reads as "now". A future
 * time (clock skew) is clamped to "now" rather than reading "in 2 minutes".
 * `now` is injectable for tests.
 */
const formatRelativeTime = (
  value: string,
  locale: Intl.LocalesArgument,
  now: Date = new Date(),
): string => {
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(value).getTime()) / 1000));
  const rtf = new Intl.RelativeTimeFormat(locale as string | string[] | undefined, {
    numeric: "auto",
  });
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 365 * 24 * 60 * 60],
    ["month", 30 * 24 * 60 * 60],
    ["week", 7 * 24 * 60 * 60],
    ["day", 24 * 60 * 60],
    ["hour", 60 * 60],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    if (seconds >= size) return rtf.format(-Math.floor(seconds / size), unit);
  }
  return rtf.format(0, "second");
};

const formatAttachmentSize = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  // Attachments now reach 5 GB; "3072.0 MB" reads worse than "3.0 GB".
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
};

const KNOWN_ACTOR_LABELS: Record<string, string> = {
  "local-admin": "Local Admin",
  "local-editor": "Local Editor",
  "local-producer": "Local Producer",
  "local-user": "Local User",
  "local-viewer": "Local Viewer",
  agent: "Agent",
  producer: "Producer",
};

const getLocalizedActorLabels = (messages?: CoreI18nMessages): Record<string, string> => ({
  "local-admin": messages?.actor.localAdmin ?? KNOWN_ACTOR_LABELS["local-admin"],
  "local-editor": messages?.actor.localEditor ?? KNOWN_ACTOR_LABELS["local-editor"],
  "local-producer": messages?.actor.localProducer ?? KNOWN_ACTOR_LABELS["local-producer"],
  "local-user": messages?.actor.localUser ?? KNOWN_ACTOR_LABELS["local-user"],
  "local-viewer": messages?.actor.localViewer ?? KNOWN_ACTOR_LABELS["local-viewer"],
  agent: messages?.actor.agent ?? KNOWN_ACTOR_LABELS.agent,
  producer: messages?.actor.producer ?? KNOWN_ACTOR_LABELS.producer,
});

const titleCaseToken = (value: string) =>
  value ? `${value.slice(0, 1).toUpperCase()}${value.slice(1).toLowerCase()}` : "";

const prettifyHumanIdentifier = (value: string) => {
  if (!/[._-]/.test(value) || !/[a-z]/i.test(value)) {
    return null;
  }
  const parts = value
    .split(/[._-]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2 || parts.some((part) => part.length > 32)) {
    return null;
  }
  return parts.map(titleCaseToken).join(" ");
};

const formatOpaqueUserId = (actorId: unknown, messages?: CoreI18nMessages): string => {
  const id = typeof actorId === "string" ? actorId.trim() : "";
  if (!id) return "—";
  return (
    getLocalizedActorLabels(messages)[id] ??
    prettifyHumanIdentifier(id) ??
    (messages
      ? fmt(messages.identity.userFallback, { id: shortIdentifier(id) })
      : `User ${shortIdentifier(id)}`)
  );
};

const formatUserRefLabel = (
  user: UserRefVO | null | undefined,
  fallbackId?: string | null,
  messages?: CoreI18nMessages,
) => {
  if (user?.name?.trim()) {
    return user.name.trim();
  }
  if (user?.email?.trim()) {
    return user.email.trim();
  }
  if (fallbackId && getLocalizedActorLabels(messages)[fallbackId]) {
    return getLocalizedActorLabels(messages)[fallbackId];
  }
  if (fallbackId) {
    return messages
      ? fmt(messages.identity.unknownUserFallback, { id: shortIdentifier(fallbackId) })
      : `Unknown user ${shortIdentifier(fallbackId)}`;
  }
  return messages?.identity.unknownUser ?? "Unknown user";
};

/**
 * The label on a people-typed CELL's chip (`member`, `created_by`, `updated_by`).
 *
 * Two fallbacks on purpose:
 * - A person the server RESOLVED gets their own name/email.
 * - An id nothing resolved goes through `formatOpaqueUserId`, which is what
 *   `created_by` cells have always used. That keeps a human-readable actor id
 *   like `field-type-agent` reading as "Field Type Agent" instead of
 *   "Unknown user field-type" — the regression that appeared the moment
 *   `created_by` started rendering as a chip.
 *
 * NOT the same as `formatUserRefLabel`, and deliberately so: that one backs
 * comment authors and CR reviewers, where "Unknown user" is the right wording
 * for someone who genuinely cannot be resolved.
 */
const formatMemberChipLabel = (
  user: UserRefVO | null | undefined,
  id: string,
  messages?: CoreI18nMessages,
): string =>
  user?.name?.trim() ? formatUserRefLabel(user, id, messages) : formatOpaqueUserId(id, messages);

/**
 * Whether a resolved person has left the space the record lives in. Only the
 * host can know (see `UserRefVO.formerMember`); an unresolved id is not former.
 */
const isFormerMember = (user: UserRefVO | null | undefined): boolean => user?.formerMember === true;

// Chinese, Japanese and Korean. Plain ranges: the phone's engine has no `\p{Script=Han}`.
const FULL_WIDTH =
  /^[\u1100-\u11ff\u3005\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff\u{20000}-\u{3ffff}]/u;

/** What stands where the picture of somebody is missing. */
const initialsFor = (label: string) => {
  const clean = label
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (!clean) {
    return "?";
  }
  // A single full-width glyph fits the compact 20px member-chip avatar.
  if (FULL_WIDTH.test(clean)) {
    return Array.from(clean)[0];
  }
  const parts = clean.split(/\s+/).map((part) => Array.from(part));
  return (
    parts.length > 1 ? `${parts[0][0]}${parts[1][0]}` : parts[0].slice(0, 2).join("")
  ).toUpperCase();
};

export {
  fieldValueToString,
  formatNumberField,
  shortIdentifier,
  formatListTime,
  formatMoment,
  formatListDateTime,
  formatDetailTime,
  formatFullTime,
  formatRelativeTime,
  formatAttachmentSize,
  KNOWN_ACTOR_LABELS,
  formatMemberChipLabel,
  isFormerMember,
  formatOpaqueUserId,
  formatUserRefLabel,
  initialsFor,
};
