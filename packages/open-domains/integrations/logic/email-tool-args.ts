import { z } from "zod";

/**
 * Runtime validation of the email tools' arguments, mirroring the JSON
 * Schemas in `EMAIL_TOOLS` (`email-tools.ts`). Keep the two in step.
 */

export const DEFAULT_FOLDER = "INBOX";
export const MAX_SEND_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_UID = 4_294_967_295;

/** Agents often send "" for an argument they mean to leave out. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => value || undefined);

const folder = z
  .string()
  .trim()
  .max(1000)
  .optional()
  .transform((value) => value || DEFAULT_FOLDER);
const uid = z.number().int().min(1).max(MAX_UID);
const uids = z
  .array(uid)
  .min(1)
  .max(100)
  .transform((list) => [...new Set(list)]);

const isoDate = z
  .string()
  .trim()
  .optional()
  .transform((value) => value || undefined)
  .refine((value) => value === undefined || /^\d{4}-\d{2}-\d{2}$/.test(value), "Use YYYY-MM-DD")
  .refine((value) => {
    if (value === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return true;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, "Not a real date");

const addressList = z.array(z.string().trim().email()).max(50).optional();

const attachment = z.strictObject({
  filename: z.string().trim().min(1).max(255),
  contentBase64: z
    .string()
    .transform((value) => value.replace(/\s+/g, ""))
    .refine(
      (value) => /^[A-Za-z0-9+/]*={0,2}$/.test(value) && value.length % 4 === 0,
      "Must be base64",
    ),
  contentType: z
    .string()
    .trim()
    .regex(/^[\w.+-]+\/[\w.+-]+$/, "Use a MIME type such as application/pdf")
    .optional(),
});

const composeShape = {
  to: addressList,
  cc: addressList,
  bcc: addressList,
  subject: z
    .string()
    .max(998)
    .optional()
    .transform((value) => value?.replace(/[\r\n]+/g, " ")),
  text: z.string().optional(),
  html: z.string().optional(),
  replyTo: z.strictObject({ folder, uid }).optional(),
  attachments: z.array(attachment).max(10).optional(),
};

const attachmentsFit = (value: { attachments?: { contentBase64: string }[] }) =>
  (value.attachments ?? []).reduce(
    (total, file) => total + Buffer.byteLength(file.contentBase64, "base64"),
    0,
  ) <= MAX_SEND_ATTACHMENT_BYTES;
const attachmentsTooLarge = {
  message: "Attachments add up to more than 10 MB",
  path: ["attachments"],
};

export const EMAIL_TOOL_ARGS = {
  email_list_folders: z.strictObject({}),
  email_search: z.strictObject({
    folder,
    text: optionalText(500),
    from: optionalText(500),
    to: optionalText(500),
    subject: optionalText(500),
    since: isoDate,
    before: isoDate,
    unread: z.boolean().optional(),
    flagged: z.boolean().optional(),
    limit: z.number().int().min(1).max(50).default(20),
  }),
  email_read: z.strictObject({
    folder,
    uid,
    maxChars: z.number().int().min(1000).max(100_000).default(20_000),
  }),
  email_get_attachment: z.strictObject({ folder, uid, index: z.number().int().min(0) }),
  email_send: z
    .strictObject({ ...composeShape, to: z.array(z.string().trim().email()).max(50) })
    .refine((value) => value.to.length + (value.cc?.length ?? 0) + (value.bcc?.length ?? 0) > 0, {
      message: "Give at least one recipient",
      path: ["to"],
    })
    .refine(attachmentsFit, attachmentsTooLarge),
  email_save_draft: z.strictObject(composeShape).refine(attachmentsFit, attachmentsTooLarge),
  email_move: z.strictObject({ folder, uids, destination: z.string().trim().min(1).max(1000) }),
  email_mark: z
    .strictObject({ folder, uids, read: z.boolean().optional(), flagged: z.boolean().optional() })
    .refine((value) => value.read !== undefined || value.flagged !== undefined, {
      message: "Pass read and/or flagged",
    }),
  email_delete: z.strictObject({ folder, uids, permanent: z.boolean().default(false) }),
};

export type EmailToolName = keyof typeof EMAIL_TOOL_ARGS;
export type EmailToolArgs<N extends EmailToolName> = z.output<(typeof EMAIL_TOOL_ARGS)[N]>;
export type SearchArgs = EmailToolArgs<"email_search">;
export type ReadArgs = EmailToolArgs<"email_read">;
export type GetAttachmentArgs = EmailToolArgs<"email_get_attachment">;
export type ComposeArgs = EmailToolArgs<"email_save_draft">;
export type MoveArgs = EmailToolArgs<"email_move">;
export type MarkArgs = EmailToolArgs<"email_mark">;
export type DeleteArgs = EmailToolArgs<"email_delete">;
export interface MessageRef {
  folder: string;
  uid: number;
}

export const isEmailToolName = (name: string): name is EmailToolName =>
  Object.hasOwn(EMAIL_TOOL_ARGS, name);

/** `to.0: Invalid email address; subject: …` — short enough for an agent to act on. */
export const describeArgIssues = (error: z.ZodError): string =>
  error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.length ? issue.path.join(".") : "arguments"}: ${issue.message}`)
    .join("; ");
