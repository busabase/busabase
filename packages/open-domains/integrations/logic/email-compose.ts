import { convert, type HtmlToTextOptions } from "html-to-text";
import MailComposer from "nodemailer/lib/mail-composer";
import type Mail from "nodemailer/lib/mailer";
import type { EmailAccount } from "../types/email";
import type { ComposeArgs } from "./email-tool-args";

/** Plain text from an HTML body: links kept (agents need them), images dropped (often huge data: URIs). */
export const HTML_TO_TEXT_OPTIONS: HtmlToTextOptions = {
  wordwrap: false,
  limits: { maxInputLength: 2_000_000 },
  selectors: [
    { selector: "img", format: "skip" },
    { selector: "a", options: { hideLinkHrefIfSameAsText: true } },
  ],
};

export const htmlToPlainText = (html: string): string => convert(html, HTML_TO_TEXT_OPTIONS).trim();

/** What a reply needs from the message it answers. */
export interface ReplyContext {
  messageId?: string;
  references: string[];
  subject: string;
}

const MAX_REFERENCES = 20;

/** `Re: <original>`, without stacking a second prefix on an existing reply. */
export const replySubject = (original: string): string => {
  const subject = original.trim();
  return /^(re|aw|sv|回复|答复)\s*[:：]/i.test(subject) ? subject : `Re: ${subject}`.trim();
};

/** The References chain for a reply: the original's chain plus its Message-ID, first entry kept when trimmed. */
export const replyReferences = (reply: ReplyContext): string[] => {
  if (!reply.messageId) return [];
  const chain = [...reply.references.filter((id) => id !== reply.messageId), reply.messageId];
  if (chain.length <= MAX_REFERENCES) return chain;
  return [chain[0] as string, ...chain.slice(-(MAX_REFERENCES - 1))];
};

/** Message-IDs (`<…>`) in a raw References header block. */
export const parseReferencesHeader = (raw: string): string[] =>
  raw.replace(/\r?\n[ \t]+/g, " ").match(/<[^<>\s]+>/g) ?? [];

/** The nodemailer message for a compose request, with reply threading and no file/URL access. */
export const buildMailOptions = (
  account: EmailAccount,
  args: ComposeArgs,
  reply?: ReplyContext,
): Mail.Options => {
  const text = args.text ?? (args.html ? htmlToPlainText(args.html) : undefined);
  const references = reply ? replyReferences(reply) : [];
  return {
    from: account.displayName
      ? { name: account.displayName, address: account.address }
      : account.address,
    ...(args.to?.length ? { to: args.to } : {}),
    ...(args.cc?.length ? { cc: args.cc } : {}),
    ...(args.bcc?.length ? { bcc: args.bcc } : {}),
    subject: args.subject ?? (reply ? replySubject(reply.subject) : ""),
    ...(text !== undefined ? { text } : {}),
    ...(args.html !== undefined ? { html: args.html } : {}),
    ...(reply?.messageId ? { inReplyTo: reply.messageId, references } : {}),
    ...(args.attachments?.length
      ? {
          attachments: args.attachments.map((file) => ({
            filename: file.filename,
            content: Buffer.from(file.contentBase64, "base64"),
            ...(file.contentType ? { contentType: file.contentType } : {}),
          })),
        }
      : {}),
    disableFileAccess: true,
    disableUrlAccess: true,
  };
};

/** The RFC 5322 source of a draft, Bcc kept so it is still there when the person opens the draft. */
export const buildDraftSource = async (mail: Mail.Options): Promise<Buffer> => {
  const node = new MailComposer(mail).compile();
  node.keepBcc = true;
  return node.build();
};
