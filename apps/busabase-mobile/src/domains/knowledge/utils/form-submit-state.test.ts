import { describe, expect, it } from "vitest";
import { isFormAtLimit, isFormSubmissionLimitError, newFormResponseKey } from "./form-submit-state";

const form = (submitLimit: number | null, submissionCount: number) =>
  ({ share: { submitLimit }, submissionCount }) as Parameters<typeof isFormAtLimit>[0];

describe("form submit state", () => {
  it("closes a Form once the shared quota is used", () => {
    expect(isFormAtLimit(form(null, 999), 0)).toBe(false);
    expect(isFormAtLimit(form(3, 2), 0)).toBe(false);
    expect(isFormAtLimit(form(3, 3), 0)).toBe(true);
    // This device's accepted response counts before the refetched total arrives.
    expect(isFormAtLimit(form(3, 2), 3)).toBe(true);
  });

  it("recognises the server's limit error by code or message", () => {
    expect(
      isFormSubmissionLimitError({ data: { errorCode: "FORM_SUBMISSION_LIMIT_REACHED" } }),
    ).toBe(true);
    expect(
      isFormSubmissionLimitError(new Error("This form has reached its submission limit.")),
    ).toBe(true);
    expect(isFormSubmissionLimitError(new Error("Network request failed"))).toBe(false);
    expect(isFormSubmissionLimitError(null)).toBe(false);
  });

  it("makes a fresh response key each time", () => {
    expect(newFormResponseKey()).not.toBe(newFormResponseKey());
    expect(newFormResponseKey().length).toBeLessThanOrEqual(128);
  });
});
