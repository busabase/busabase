import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

/**
 * File node versions (topbar History button → "Version history" dialog).
 *
 * Wording: switching back to an earlier version is "Make current" (zh 设为当前
 * 版本), not "Restore" — 恢复 / Restore stays reserved for the Trash, and
 * 还原 / Revert for undoing a record change.
 */
const en = {
  button: "Version history",
  title: "Version history",
  description:
    "Upload a new version to replace this file but keep its link, name and place in the tree. Earlier versions stay here to download or make current again.",
  upload: "Upload new version",
  uploading: "Uploading… {progress}%",
  confirming: "Saving…",
  versionNumber: "Version {number}",
  current: "Current",
  original: "Original",
  download: "Download",
  makeCurrent: "Make current",
  makingCurrent: "Switching…",
  uploadMessage: "Upload new version: {fileName}",
  makeCurrentMessage: "Make {fileName} the current version",
  uploaded: "New version uploaded.",
  madeCurrent: "{fileName} is the current version again.",
  submitted: "Submitted for review. It takes effect once approved.",
  uploadFailed: "Could not upload the new version. Try again.",
  makeCurrentFailed: "Could not switch versions. Try again.",
  loading: "Loading versions…",
  loadFailed: "Could not load the version history.",
  onlyOne: "This is the only version so far.",
  close: "Close",
};

export type FileVersionsMessages = typeof en;

export const fileVersionsMessages: Record<CoreLocale, FileVersionsMessages> = localizedCopy(
  "file-versions:fileVersionsMessages",
  en,
);
