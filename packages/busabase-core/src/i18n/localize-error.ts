import {
  type FileTooLargeErrorData,
  formatFileSize,
  getFileTooLargeErrorData,
} from "open-domains/attachments/utils";
import { CONVERT_FIELD_GONE_MESSAGE } from "../domains/base/utils/field-conversion";
import {
  FORM_REQUIRED_WHITEBOARD_MESSAGE,
  FORM_WHITEBOARD_UNSUPPORTED_MESSAGE,
} from "../domains/form/utils/field-support-errors";
import {
  FORM_SIGN_IN_REQUIRED_MESSAGE,
  FORM_SUBMISSION_KEY_CONFLICT_MESSAGE,
  FORM_SUBMISSION_LIMIT_REACHED_MESSAGE,
} from "../domains/form/utils/submission-errors";
import { fmt } from "./fmt";
import type { CoreI18nMessages } from "./messages";

const NODE_PERMISSION_MESSAGE_MAP = {
  read: "requiresReadOnNode",
  changeRequest: "requiresChangeRequestOnNode",
  write: "requiresWriteOnNode",
  manage: "requiresManageOnNode",
} as const satisfies Record<string, keyof CoreI18nMessages["permissions"]>;

const NODE_PERMISSION_PATTERN = /^Requires (read|changeRequest|write|manage) access on this node$/;

const ANONYMOUS_FORM_SUBMIT_PERMISSION_PATTERN =
  /^Not available to anonymous visitors: (?:[\w-]+\.)*forms\.submit$/;

const FORM_ALREADY_EXISTS_MESSAGE =
  "A form already exists for this node. Use the update form endpoint instead.";
// Thrown (CONFLICT) by `nodeSlugConflict` in logic/node-slug.ts.
const NODE_SLUG_CONFLICT_PATTERN =
  /^The \S+ slug "([^"]*)" is already used in this workspace\. Choose a different slug\.$/;
const INVALID_FORM_CURSOR_MESSAGE = "The form cursor is invalid.";
// Thrown (BAD_REQUEST) when proposing or merging the deletion of a Base's last view.
const LAST_VIEW_DELETE_MESSAGE =
  "A Base must keep at least one view. Create another view before deleting this one.";
// Thrown (TIMEOUT) by `stopped` in logic/search-execution.ts.
const SEARCH_TIMEOUT_MESSAGE =
  "Search took too long. Narrow the search to a Base or folder and try again.";
// Thrown (TIMEOUT / BAD_REQUEST) by domains/base/logic/record-list-guards.ts.
export const VIEW_TOO_LARGE_MESSAGE =
  "This view has too many records to work through. Add a filter to narrow it, then try again.";
const MAX_PRESENTED_ERROR_LENGTH = 300;

export function localizeCoreErrorMessage(messages: CoreI18nMessages, message: string): string {
  if (message === CONVERT_FIELD_GONE_MESSAGE) {
    return messages.base.conversionFieldGone;
  }
  if (message === FORM_SUBMISSION_KEY_CONFLICT_MESSAGE) {
    return messages.form.submissionChanged;
  }
  if (message === FORM_SUBMISSION_LIMIT_REACHED_MESSAGE) {
    return messages.form.collectionClosedBody;
  }
  if (message === FORM_SIGN_IN_REQUIRED_MESSAGE) {
    return messages.form.signInRequired;
  }
  if (ANONYMOUS_FORM_SUBMIT_PERMISSION_PATTERN.test(message)) {
    return messages.form.anonymousSubmitNotAllowed;
  }
  if (message === FORM_ALREADY_EXISTS_MESSAGE) {
    return messages.form.alreadyExists;
  }
  if (message === INVALID_FORM_CURSOR_MESSAGE) {
    return messages.form.invalidCursor;
  }
  if (message === FORM_WHITEBOARD_UNSUPPORTED_MESSAGE) {
    return messages.form.whiteboardUnsupported;
  }
  if (message === FORM_REQUIRED_WHITEBOARD_MESSAGE) {
    return messages.form.requiredWhiteboard;
  }
  if (message === LAST_VIEW_DELETE_MESSAGE) {
    return messages.base.lastViewCannotBeDeleted;
  }
  if (message === SEARCH_TIMEOUT_MESSAGE) {
    return messages.search.timedOut;
  }
  if (message === VIEW_TOO_LARGE_MESSAGE) {
    return messages.base.viewTooLarge;
  }
  const slugConflictMatch = NODE_SLUG_CONFLICT_PATTERN.exec(message);
  if (slugConflictMatch) {
    return fmt(messages.common.slugTaken, { slug: slugConflictMatch[1] ?? "" });
  }
  const permissionMatch = NODE_PERMISSION_PATTERN.exec(message);
  if (permissionMatch) {
    const level = permissionMatch[1] as keyof typeof NODE_PERMISSION_MESSAGE_MAP;
    return messages.permissions[NODE_PERMISSION_MESSAGE_MAP[level]];
  }

  return message;
}

const truncateErrorMessage = (message: string): string => {
  const characters = Array.from(message.trim());
  if (characters.length <= MAX_PRESENTED_ERROR_LENGTH) return characters.join("");
  return `${characters.slice(0, MAX_PRESENTED_ERROR_LENGTH - 1).join("")}…`;
};

/**
 * "“video.mp4” (12 MB) is larger than the 10 MB per-file limit." — plus the
 * upgrade hint when the host reported a bigger limit it can unlock.
 */
export function presentFileTooLarge(
  messages: CoreI18nMessages,
  data: FileTooLargeErrorData,
): string {
  const limit = formatFileSize(data.limit);
  const reason =
    data.fileName && typeof data.sizeBytes === "number"
      ? fmt(messages.upload.fileTooLarge, {
          name: data.fileName,
          size: formatFileSize(data.sizeBytes),
          limit,
        })
      : fmt(messages.upload.fileTooLargeUnnamed, { limit });
  if (typeof data.upgradeLimit === "number" && data.upgradeLimit > data.limit) {
    return `${reason} ${fmt(messages.upload.upgradeForLargerFiles, {
      limit: formatFileSize(data.upgradeLimit),
    })}`;
  }
  return reason;
}

/** Show the server's reason in every locale, bounded so diagnostics cannot overwhelm the UI. */
export function presentCoreError(
  messages: CoreI18nMessages,
  _locale: string,
  error: unknown,
  fallback: string,
): string {
  const tooLarge = getFileTooLargeErrorData(error);
  if (tooLarge) return presentFileTooLarge(messages, tooLarge);
  if (!(error instanceof Error)) return fallback;
  const localized = localizeCoreErrorMessage(messages, error.message);
  return truncateErrorMessage(localized) || fallback;
}
