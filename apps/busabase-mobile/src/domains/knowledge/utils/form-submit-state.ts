import type { FormVO } from "busabase-contract/types";
import {
  FORM_SUBMISSION_LIMIT_REACHED_ERROR_CODE,
  FORM_SUBMISSION_LIMIT_REACHED_MESSAGE,
} from "busabase-core/form/submission-errors";

/** The server refused the response because the Form's shared quota is used up. */
export const isFormSubmissionLimitError = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const { data, message } = error as { data?: { errorCode?: unknown }; message?: unknown };
  return (
    data?.errorCode === FORM_SUBMISSION_LIMIT_REACHED_ERROR_CODE ||
    message === FORM_SUBMISSION_LIMIT_REACHED_MESSAGE
  );
};

/**
 * Whether the Form has no room for another response. `acceptedCount` is what
 * this device has seen accepted, so a response that just used the last slot
 * closes the Form before the refetched count arrives (same rule as the web).
 */
export const isFormAtLimit = (
  form: Pick<FormVO, "share" | "submissionCount">,
  acceptedCount: number,
): boolean =>
  form.share.submitLimit != null &&
  Math.max(form.submissionCount, acceptedCount) >= form.share.submitLimit;

/** One key per response, so a retry after a dropped reply can't be counted twice. */
export const newFormResponseKey = (): string =>
  `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
