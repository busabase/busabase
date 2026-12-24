import {
  type FetchMessageObject,
  type FetchQueryObject,
  ImapFlow,
  type ListResponse,
  type MessageAddressObject,
  type SearchObject,
} from "imapflow";
import { type AddressObject, type Attachment, type ParsedMail, simpleParser } from "mailparser";
import type { EmailAccount } from "../types/email";
import { htmlToPlainText, parseReferencesHeader, type ReplyContext } from "./email-compose";
import { EmailToolError, toEmailIntegrationError } from "./email-errors";
import { resolveEmailConnectTarget } from "./email-network-guard";
import type {
  DeleteArgs,
  GetAttachmentArgs,
  MarkArgs,
  MessageRef,
  MoveArgs,
  ReadArgs,
  SearchArgs,
} from "./email-tool-args";
import type { EmailToolOptions } from "./email-tools";

const CONNECT_TIMEOUT_MS = 20_000;
/** Inactivity limit; above the connect timeout because a TEXT search on a large mailbox can be silent for a while. */
const SOCKET_TIMEOUT_MS = 60_000;
/** Largest message `email_read` / `email_get_attachment` download and parse in memory. */
const MAX_MESSAGE_BYTES = 40 * 1024 * 1024;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_ATTACHMENT_TEXT_BYTES = 512 * 1024;
/** Server search hits examined at most when from/to/subject are re-checked client-side. */
export const MAX_SEARCH_SCANNED = 500;
const SEARCH_BATCH = 100;

const DRAFTS_FALLBACK_NAMES = ["Drafts", "Draft", "草稿箱", "[Gmail]/Drafts"];
const TRASH_FALLBACK_NAMES = ["Trash", "Deleted Messages", "Deleted", "已删除", "[Gmail]/Trash"];

/** Opens an IMAP session (logged in), runs `run`, and always logs out. Auth/network failures become `EmailIntegrationError`. */
export const withImapClient = async <T>(
  account: EmailAccount,
  options: EmailToolOptions,
  run: (client: ImapFlow) => Promise<T>,
): Promise<T> => {
  const target = await resolveEmailConnectTarget(account.imap, "imap", options);
  const client = new ImapFlow({
    host: target.host,
    ...(target.servername ? { servername: target.servername } : {}),
    port: account.imap.port,
    secure: account.imap.security === "tls",
    ...(account.imap.security === "starttls" ? { doSTARTTLS: true } : {}),
    auth: { user: account.username ?? account.address, pass: account.password },
    // Sent with the IMAP ID command; NetEase refuses mailbox access to clients that do not identify.
    clientInfo: {
      name: options.clientName,
      version: options.clientVersion ?? "1.0.0",
      vendor: options.clientName,
      "support-url": false,
    },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  });
  // An unhandled 'error' event would crash the process; failures surface through the awaited calls.
  client.on("error", () => undefined);
  let connected = false;
  try {
    await client.connect();
    connected = true;
    return await run(client);
  } catch (error) {
    throw toEmailIntegrationError(error, "imap", account.imap.host, account.password) ?? error;
  } finally {
    if (connected) await client.logout().catch(() => undefined);
    try {
      client.close();
    } catch {
      // already closed
    }
  }
};

const isMissingMailboxError = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "mailboxMissing" in error &&
  error.mailboxMissing === true;

const folderNotFound = (folder: string) =>
  new EmailToolError(`Folder "${folder}" not found. Use email_list_folders for the folder paths.`);

/** Selects `folder` (EXAMINE when read-only) for the duration of `run`. */
const inFolder = async <T>(
  client: ImapFlow,
  folder: string,
  readOnly: boolean,
  run: () => Promise<T>,
): Promise<T> => {
  let lock: Awaited<ReturnType<ImapFlow["getMailboxLock"]>>;
  try {
    lock = await client.getMailboxLock(folder, { readOnly });
  } catch (error) {
    if (isMissingMailboxError(error)) throw folderNotFound(folder);
    throw error;
  }
  try {
    return await run();
  } finally {
    lock.release();
  }
};

const isInbox = (path: string) => path.toUpperCase() === "INBOX";
const samePath = (a: string, b: string) => a === b || (isInbox(a) && isInbox(b));

const listSelectableFolders = async (
  client: ImapFlow,
  statusQuery?: { messages: true; unseen: true },
) => {
  const folders = await client.list(statusQuery ? { statusQuery } : undefined);
  return folders.filter(
    (folder) => !hasFlag(folder.flags, "\\Noselect") && !hasFlag(folder.flags, "\\NonExistent"),
  );
};

const hasFlag = (flags: Set<string> | undefined, flag: string) =>
  [...(flags ?? [])].some((value) => value.toLowerCase() === flag.toLowerCase());

const findFolder = (folders: ListResponse[], path: string) =>
  folders.find((folder) => samePath(folder.path, path));

/** The folder with this special use, else one with a well-known name. */
const findSpecialFolder = (folders: ListResponse[], specialUse: string, fallbackNames: string[]) =>
  folders.find((folder) => folder.specialUse === specialUse) ??
  folders.find((folder) =>
    fallbackNames.some(
      (name) =>
        name.toLowerCase() === folder.path.toLowerCase() ||
        name.toLowerCase() === folder.name.toLowerCase(),
    ),
  );

export interface EmailAddressVO {
  name?: string;
  address: string;
}

const fromEnvelope = (list: MessageAddressObject[] | undefined): EmailAddressVO[] =>
  (list ?? []).flatMap((entry) =>
    entry.address ? [{ ...(entry.name ? { name: entry.name } : {}), address: entry.address }] : [],
  );

const fromParsed = (value: AddressObject | AddressObject[] | undefined): EmailAddressVO[] => {
  const flatten = (entries: AddressObject["value"]): EmailAddressVO[] =>
    entries.flatMap((entry) => [
      ...(entry.address
        ? [{ ...(entry.name ? { name: entry.name } : {}), address: entry.address }]
        : []),
      ...(entry.group ? flatten(entry.group) : []),
    ]);
  return (Array.isArray(value) ? value : value ? [value] : []).flatMap((header) =>
    flatten(header.value),
  );
};

const toIso = (value: Date | string | undefined): string | null => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

const SUMMARY_QUERY: FetchQueryObject = {
  uid: true,
  envelope: true,
  flags: true,
  size: true,
  internalDate: true,
};

const toSummary = (message: FetchMessageObject) => {
  const envelope = message.envelope;
  return {
    uid: message.uid,
    messageId: envelope?.messageId ?? null,
    date: toIso(envelope?.date ?? message.internalDate),
    from: fromEnvelope(envelope?.from)[0] ?? null,
    to: fromEnvelope(envelope?.to),
    cc: fromEnvelope(envelope?.cc),
    subject: envelope?.subject ?? "",
    unread: !hasFlag(message.flags, "\\Seen"),
    flagged: hasFlag(message.flags, "\\Flagged"),
    size: message.size ?? null,
  };
};

const normalize = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();
const addressesContain = (list: MessageAddressObject[] | undefined, needle: string) =>
  (list ?? []).some((entry) =>
    normalize(`${entry.name ?? ""} ${entry.address ?? ""}`).includes(normalize(needle)),
  );

/**
 * Whether the envelope really matches from/to/subject. Some servers (Tencent
 * Exmail) ignore FROM/TO in SEARCH and answer as if they were not there.
 */
export const envelopeMatches = (
  message: FetchMessageObject,
  args: Pick<SearchArgs, "from" | "to" | "subject">,
) => {
  const envelope = message.envelope;
  if (args.from && !addressesContain(envelope?.from, args.from)) return false;
  if (args.to && !addressesContain(envelope?.to, args.to)) return false;
  if (args.subject && !normalize(envelope?.subject ?? "").includes(normalize(args.subject)))
    return false;
  return true;
};

export const listFolders = async (client: ImapFlow) => {
  const folders = await listSelectableFolders(client, { messages: true, unseen: true });
  return {
    folders: folders.map((folder) => ({
      path: folder.path,
      name: folder.name,
      specialUse: folder.specialUse ?? null,
      messages: folder.status?.messages ?? null,
      unseen: folder.status?.unseen ?? null,
    })),
  };
};

const serverSearch = async (client: ImapFlow, args: SearchArgs, withEnvelopeCriteria: boolean) => {
  const query: SearchObject = {};
  if (args.text) query.text = args.text;
  if (withEnvelopeCriteria) {
    if (args.from) query.from = args.from;
    if (args.to) query.to = args.to;
    if (args.subject) query.subject = args.subject;
  }
  if (args.since) query.since = args.since;
  if (args.before) query.before = args.before;
  if (args.unread !== undefined) query.seen = !args.unread;
  if (args.flagged !== undefined) query.flagged = args.flagged;
  const found = await client.search(Object.keys(query).length ? query : { all: true }, {
    uid: true,
  });
  if (!found) {
    throw new EmailToolError(
      args.text
        ? "The mail server refused this search. Some servers cannot search message text (or text in this language): try from, subject or since/before instead."
        : "The mail server refused this search.",
    );
  }
  return [...found].sort((a, b) => b - a);
};

/** Fetches candidates newest first and keeps the ones whose envelope really matches. */
const collectMatches = async (
  client: ImapFlow,
  args: SearchArgs,
  candidates: number[],
  recheck: boolean,
  wanted: number,
  budget: number,
) => {
  const scanLimit = recheck ? Math.min(candidates.length, budget) : candidates.length;
  const messages: FetchMessageObject[] = [];
  let consumed = 0;
  scan: while (messages.length < wanted && consumed < scanLimit) {
    const batch = candidates.slice(
      consumed,
      Math.min(scanLimit, consumed + (recheck ? SEARCH_BATCH : wanted)),
    );
    const fetched = new Map(
      (await client.fetchAll(batch, SUMMARY_QUERY, { uid: true })).map((message) => [
        message.uid,
        message,
      ]),
    );
    for (const uid of batch) {
      consumed += 1;
      const message = fetched.get(uid);
      // Absent: expunged since the SEARCH.
      if (!message || (recheck && !envelopeMatches(message, args))) continue;
      messages.push(message);
      if (messages.length === wanted) break scan;
    }
  }
  return {
    messages,
    scanned: candidates.slice(0, consumed),
    exhausted: consumed >= candidates.length,
  };
};

/**
 * Servers disagree on FROM/TO/SUBJECT in SEARCH: Tencent Exmail ignores them
 * (too many hits, removed by re-checking each envelope), while others only
 * match whole addresses or words (too few: Gmail, GreenMail). So when the
 * server's answer falls short, the newest messages matching only the date,
 * flag and text criteria are checked here as well.
 */
export const searchMessages = (client: ImapFlow, args: SearchArgs) =>
  inFolder(client, args.folder, true, async () => {
    const recheck = Boolean(args.from || args.to || args.subject);
    const first = await collectMatches(
      client,
      args,
      await serverSearch(client, args, true),
      recheck,
      args.limit,
      MAX_SEARCH_SCANNED,
    );
    let found = first.messages;
    let exhausted = first.exhausted;
    if (recheck && found.length < args.limit) {
      const seen = new Set(first.scanned);
      const broader = (await serverSearch(client, args, false)).filter((uid) => !seen.has(uid));
      const second = await collectMatches(
        client,
        args,
        broader,
        true,
        args.limit - found.length,
        MAX_SEARCH_SCANNED - first.scanned.length,
      );
      found = [...found, ...second.messages].sort((a, b) => b.uid - a.uid);
      exhausted = second.exhausted;
    }
    return {
      folder: args.folder,
      messages: found.map(toSummary),
      truncated: !exhausted,
      ...(recheck && !exhausted && found.length < args.limit
        ? {
            note: `Only the newest ${MAX_SEARCH_SCANNED} messages were checked; narrow the search with since/before.`,
          }
        : {}),
    };
  });

const messageNotFound = (ref: MessageRef) =>
  new EmailToolError(
    `No message with UID ${ref.uid} in "${ref.folder}". Use email_search to find it.`,
  );

/** Downloads (BODY.PEEK, so \Seen is untouched) and parses one message. Call inside `inFolder`. */
const fetchParsedMessage = async (client: ImapFlow, ref: MessageRef) => {
  const meta = await client.fetchOne(
    String(ref.uid),
    { uid: true, size: true, flags: true },
    { uid: true },
  );
  if (!meta) throw messageNotFound(ref);
  if ((meta.size ?? 0) > MAX_MESSAGE_BYTES) {
    throw new EmailToolError(
      `This message is ${megabytes(meta.size ?? 0)} MB, larger than the ${megabytes(MAX_MESSAGE_BYTES)} MB that can be opened here. Open it in the mail app.`,
    );
  }
  const full = await client.fetchOne(String(ref.uid), { uid: true, source: true }, { uid: true });
  if (!full || !full.source) throw messageNotFound(ref);
  const parsed = await simpleParser(full.source, {
    skipHtmlToText: true,
    keepCidLinks: true,
    skipTextToHtml: true,
  });
  return { parsed, flags: meta.flags };
};

const megabytes = (bytes: number) => Math.round((bytes / 1024 / 1024) * 10) / 10;

const bodyText = (parsed: ParsedMail) => {
  if (parsed.text?.trim()) return parsed.text.trim();
  if (typeof parsed.html === "string" && parsed.html) return htmlToPlainText(parsed.html);
  return "";
};

const referencesOf = (parsed: ParsedMail) =>
  Array.isArray(parsed.references)
    ? parsed.references
    : parsed.references
      ? [parsed.references]
      : [];

export const readMessage = (client: ImapFlow, args: ReadArgs) =>
  inFolder(client, args.folder, true, async () => {
    const { parsed, flags } = await fetchParsedMessage(client, args);
    const body = bodyText(parsed);
    return {
      folder: args.folder,
      uid: args.uid,
      messageId: parsed.messageId ?? null,
      inReplyTo: parsed.inReplyTo ?? null,
      references: referencesOf(parsed),
      date: toIso(parsed.date),
      from: fromParsed(parsed.from)[0] ?? null,
      to: fromParsed(parsed.to),
      cc: fromParsed(parsed.cc),
      replyTo: fromParsed(parsed.replyTo),
      subject: parsed.subject ?? "",
      unread: !hasFlag(flags, "\\Seen"),
      flagged: hasFlag(flags, "\\Flagged"),
      text: body.length > args.maxChars ? body.slice(0, args.maxChars) : body,
      truncated: body.length > args.maxChars,
      attachments: parsed.attachments.map((attachment, index) => ({
        index,
        filename: attachment.filename ?? null,
        contentType: attachment.contentType,
        size: attachment.size,
      })),
    };
  });

const TEXTUAL_TYPE =
  /^(text\/|message\/rfc822$|application\/(json|xml|csv|javascript|x-javascript|x-yaml|yaml|x-sh|sql|rtf)$|application\/[\w.-]+\+(json|xml)$)/i;

const charsetOf = (attachment: Attachment): string | undefined => {
  const header = attachment.headers.get("content-type");
  const params: unknown =
    header && typeof header === "object" && !Array.isArray(header) && "params" in header
      ? header.params
      : undefined;
  return typeof params === "object" &&
    params !== null &&
    "charset" in params &&
    typeof params.charset === "string"
    ? params.charset
    : undefined;
};

const decodeText = (content: Buffer, charset: string | undefined) => {
  try {
    return new TextDecoder(charset ?? "utf-8").decode(content);
  } catch {
    return new TextDecoder("utf-8").decode(content);
  }
};

export const getAttachment = (client: ImapFlow, args: GetAttachmentArgs) =>
  inFolder(client, args.folder, true, async () => {
    const { parsed } = await fetchParsedMessage(client, args);
    const attachment = parsed.attachments[args.index];
    if (!attachment) {
      const count = parsed.attachments.length;
      throw new EmailToolError(
        count
          ? `No attachment with index ${args.index}; this message has ${count} (indexes 0-${count - 1}).`
          : "This message has no attachments.",
      );
    }
    if (attachment.size > MAX_ATTACHMENT_BYTES) {
      throw new EmailToolError(
        `This attachment is ${megabytes(attachment.size)} MB; at most ${megabytes(MAX_ATTACHMENT_BYTES)} MB can be downloaded here.`,
      );
    }
    const textual =
      TEXTUAL_TYPE.test(attachment.contentType) && attachment.size <= MAX_ATTACHMENT_TEXT_BYTES;
    return {
      folder: args.folder,
      uid: args.uid,
      index: args.index,
      filename: attachment.filename ?? null,
      contentType: attachment.contentType,
      size: attachment.size,
      contentBase64: attachment.content.toString("base64"),
      ...(textual ? { text: decodeText(attachment.content, charsetOf(attachment)) } : {}),
    };
  });

/** Message-ID, References and Subject of the message being answered. */
export const readReplyContext = (client: ImapFlow, ref: MessageRef): Promise<ReplyContext> =>
  inFolder(client, ref.folder, true, async () => {
    const message = await client.fetchOne(
      String(ref.uid),
      { uid: true, envelope: true, headers: ["references"] },
      { uid: true },
    );
    if (!message) {
      throw new EmailToolError(`No message with UID ${ref.uid} in "${ref.folder}" to reply to.`);
    }
    return {
      ...(message.envelope?.messageId ? { messageId: message.envelope.messageId } : {}),
      references: message.headers ? parseReferencesHeader(message.headers.toString("utf8")) : [],
      subject: message.envelope?.subject ?? "",
    };
  });

export const appendDraft = async (client: ImapFlow, source: Buffer) => {
  const drafts = findSpecialFolder(
    await listSelectableFolders(client),
    "\\Drafts",
    DRAFTS_FALLBACK_NAMES,
  );
  if (!drafts) throw new EmailToolError("This mailbox has no Drafts folder to save the draft in.");
  const result = await client.append(drafts.path, source, ["\\Draft", "\\Seen"]);
  if (!result)
    throw new EmailToolError(`The mail server did not save the draft in "${drafts.path}".`);
  return { folder: drafts.path, uid: result.uid ?? null };
};

/** Splits UIDs into those present in the selected folder and those not; none present is an error. */
const existingUids = async (client: ImapFlow, folder: string, uids: number[]) => {
  const present = new Set(
    (await client.fetchAll(uids, { uid: true }, { uid: true })).map((message) => message.uid),
  );
  const found = uids.filter((uid) => present.has(uid));
  const notFound = uids.filter((uid) => !present.has(uid));
  if (found.length === 0) {
    throw new EmailToolError(
      `None of these messages are in "${folder}" (UIDs ${notFound.join(", ")}). Use email_search to find them.`,
    );
  }
  return { found, notFound };
};

export const moveMessages = async (client: ImapFlow, args: MoveArgs) => {
  const destination = findFolder(await listSelectableFolders(client), args.destination);
  if (!destination) throw folderNotFound(args.destination);
  if (samePath(destination.path, args.folder)) {
    throw new EmailToolError(`The messages are already in "${destination.path}".`);
  }
  return inFolder(client, args.folder, false, async () => {
    const { found, notFound } = await existingUids(client, args.folder, args.uids);
    if (!(await client.messageMove(found, destination.path, { uid: true }))) {
      throw new EmailToolError(
        `The mail server did not move the messages to "${destination.path}".`,
      );
    }
    return { moved: found, notFound, destination: destination.path };
  });
};

export const markMessages = (client: ImapFlow, args: MarkArgs) =>
  inFolder(client, args.folder, false, async () => {
    const { found, notFound } = await existingUids(client, args.folder, args.uids);
    const changes: [boolean | undefined, string][] = [
      [args.read, "\\Seen"],
      [args.flagged, "\\Flagged"],
    ];
    for (const [value, flag] of changes) {
      if (value === undefined) continue;
      const done = value
        ? await client.messageFlagsAdd(found, [flag], { uid: true })
        : await client.messageFlagsRemove(found, [flag], { uid: true });
      if (!done)
        throw new EmailToolError(`The mail server did not update ${flag} on the messages.`);
    }
    return {
      marked: found,
      notFound,
      ...(args.read !== undefined ? { read: args.read } : {}),
      ...(args.flagged !== undefined ? { flagged: args.flagged } : {}),
    };
  });

/**
 * Moves to Trash, or erases (\Deleted + UID EXPUNGE of just these UIDs) when
 * `permanent` is set or the folder is the Trash itself.
 */
export const deleteMessages = async (client: ImapFlow, args: DeleteArgs) => {
  const trash = findSpecialFolder(
    await listSelectableFolders(client),
    "\\Trash",
    TRASH_FALLBACK_NAMES,
  );
  const alreadyInTrash = Boolean(trash && samePath(trash.path, args.folder));
  if (!args.permanent && !alreadyInTrash) {
    if (!trash) {
      throw new EmailToolError(
        "This mailbox has no Trash folder. Pass permanent: true to erase the messages for good, or move them with email_move.",
      );
    }
    return inFolder(client, args.folder, false, async () => {
      const { found, notFound } = await existingUids(client, args.folder, args.uids);
      if (!(await client.messageMove(found, trash.path, { uid: true }))) {
        throw new EmailToolError(`The mail server did not move the messages to "${trash.path}".`);
      }
      return { deleted: found, notFound, movedTo: trash.path };
    });
  }
  return inFolder(client, args.folder, false, async () => {
    const { found, notFound } = await existingUids(client, args.folder, args.uids);
    if (!(await client.messageDelete(found, { uid: true }))) {
      throw new EmailToolError("The mail server did not delete the messages.");
    }
    return { deleted: found, notFound, movedTo: null };
  });
};
