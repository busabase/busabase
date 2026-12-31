import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

/** Files that go along with a task or a comment. */
const en = {
  attach: "Attach files",
  attachHint: "Attach files. You can also drop or paste them here.",
  drop: "Drop files to attach them",
  uploading: "Uploading…",
  uploadingPercent: "Uploading… {percent}%",
  failed: "Not uploaded. Try again.",
  retry: "Upload {name} again",
  remove: "Remove {name}",
  /** On a file's page, next to the content that uses it. */
  inTask: "Task",
  inComment: "Comment",
  outOfSight: "It is used in a task or a comment that you cannot open.",
};

export type AttachedFileMessages = typeof en;

export const attachedFileMessages: Record<CoreLocale, AttachedFileMessages> = localizedCopy(
  "attached-files:attachedFileMessages",
  en,
);
