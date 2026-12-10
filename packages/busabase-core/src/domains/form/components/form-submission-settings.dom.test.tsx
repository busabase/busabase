// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { FormVO } from "busabase-contract/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider, type CoreLocale } from "../../../i18n";
import { coreMessagesByLocale } from "../../../i18n/catalog";
import { localizeCoreErrorMessage } from "../../../i18n/localize-error";
import {
  FORM_SUBMISSION_KEY_CONFLICT_MESSAGE,
  FORM_SUBMISSION_LIMIT_REACHED_MESSAGE,
} from "../utils/submission-errors";
import { FormSubmissionSettings } from "./form-submission-settings";

const form = {
  nodeId: "node-1",
  share: { isPublic: true, anonymousSubmit: true },
  submissionCount: 23,
} as FormVO;

const showSettings = (
  current = form,
  update = vi.fn(async () => ({})),
  onSaved = vi.fn(async () => ({})),
  locale: CoreLocale = "en",
) => {
  const orpc = {
    forms: { update: { mutationOptions: () => ({ mutationFn: update }) } },
  } as unknown as BusabaseQueryUtils;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CoreI18nProvider locale={locale}>
        <FormSubmissionSettings form={current} onSaved={onSaved} orpc={orpc} />
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
  return { update, onSaved };
};

afterEach(cleanup);

describe("Form submission settings", () => {
  it("leaves legacy forms unchanged until saved, and saves the limit without losing sharing flags", async () => {
    const { update, onSaved } = showSettings();
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText("23 submissions received")).not.toBeNull();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("radio", { name: "Limit the number of submissions" }));
    const limit = screen.getByRole("textbox", { name: "Maximum submissions" });
    fireEvent.change(limit, { target: { value: "1.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save submission settings" }));
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(
      "Enter a whole number between 1 and 30,000.",
    );
    fireEvent.change(limit, { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "Save submission settings" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(update).toHaveBeenCalledWith(
      {
        nodeId: "node-1",
        share: {
          isPublic: true,
          anonymousSubmit: true,
          showSubmitAnother: true,
          submitLimit: 100,
        },
      },
      expect.anything(),
    );
  });

  it("shows neutral guidance before an untouched quota field is validated", () => {
    showSettings();
    fireEvent.click(screen.getByRole("radio", { name: "Limit the number of submissions" }));
    const limit = screen.getByRole("textbox", { name: "Maximum submissions" });
    expect((limit as HTMLInputElement).value).toBe("");
    expect(limit.getAttribute("aria-invalid")).toBe("false");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("1–30,000 submissions, in whole numbers.")).not.toBeNull();

    fireEvent.change(limit, { target: { value: "30001" } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.blur(limit);
    expect(limit.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.queryByText("1–30,000 submissions, in whole numbers.")).toBeNull();

    fireEvent.change(limit, { target: { value: "30000" } });
    expect(limit.getAttribute("aria-invalid")).toBe("false");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("1–30,000 submissions, in whole numbers.")).not.toBeNull();
  });

  it("validates an empty quota on save and resets feedback when the mode changes", () => {
    const { update } = showSettings();
    fireEvent.click(screen.getByRole("radio", { name: "Limit the number of submissions" }));
    fireEvent.click(screen.getByRole("button", { name: "Save submission settings" }));
    expect(screen.getByRole("alert").textContent).toBe(
      "Enter a whole number between 1 and 30,000.",
    );
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "Unlimited" }));
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Limit the number of submissions" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["0", "-1", "1.5", "30001", "2147483647"])(
    "rejects %s on blur and prevents an invalid write",
    (input) => {
      const { update } = showSettings();
      fireEvent.click(screen.getByRole("radio", { name: "Limit the number of submissions" }));
      const limit = screen.getByRole("textbox", { name: "Maximum submissions" });
      fireEvent.change(limit, { target: { value: input } });
      fireEvent.blur(limit);
      expect(limit.getAttribute("aria-invalid")).toBe("true");
      expect(screen.getByRole("alert").textContent).toBe(
        "Enter a whole number between 1 and 30,000.",
      );
      fireEvent.click(screen.getByRole("button", { name: "Save submission settings" }));
      expect(update).not.toHaveBeenCalled();
    },
  );

  it.each(["1", "30000"])("saves %s as an integer", async (input) => {
    const { update } = showSettings();
    fireEvent.click(screen.getByRole("radio", { name: "Limit the number of submissions" }));
    const limit = screen.getByRole("textbox", { name: "Maximum submissions" });
    fireEvent.change(limit, { target: { value: input } });
    fireEvent.blur(limit);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save submission settings" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          share: expect.objectContaining({ submitLimit: Number(input) }),
        }),
        expect.anything(),
      ),
    );
  });

  it("removes an existing limit when unlimited is saved", async () => {
    const { update } = showSettings({
      ...form,
      share: { ...form.share, submitLimit: 50, showSubmitAnother: true },
    });
    fireEvent.click(screen.getByRole("radio", { name: "Unlimited" }));
    fireEvent.click(screen.getByRole("button", { name: "Save submission settings" }));
    await waitFor(() => expect(update).toHaveBeenCalledOnce());
    expect(update).toHaveBeenCalledWith(
      {
        nodeId: "node-1",
        share: { isPublic: true, anonymousSubmit: true, showSubmitAnother: true },
      },
      expect.anything(),
    );
  });

  it("retains settings after a failed save so they can be retried", async () => {
    const update = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue({});
    showSettings(form, update);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Save submission settings" }));
    await screen.findByRole("alert");
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Save submission settings" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  });

  it("retries a failed refresh without writing the quota twice", async () => {
    const update = vi.fn(async () => ({}));
    const onSaved = vi
      .fn()
      .mockRejectedValueOnce(new Error("Reload failed"))
      .mockResolvedValueOnce({});
    showSettings(form, update, onSaved);
    fireEvent.click(screen.getByRole("radio", { name: "Limit the number of submissions" }));
    const limit = screen.getByRole("textbox", { name: "Maximum submissions" });
    fireEvent.change(limit, { target: { value: "30000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save submission settings" }));
    await screen.findByRole("alert");
    expect((limit as HTMLInputElement).value).toBe("30000");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
    expect(update).toHaveBeenCalledOnce();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(Object.keys(coreMessagesByLocale) as CoreLocale[])(
    "formats neutral guidance and invalid quota feedback in %s",
    (locale) => {
      const messages = coreMessagesByLocale[locale];
      showSettings(
        form,
        vi.fn(async () => ({})),
        vi.fn(async () => ({})),
        locale,
      );
      fireEvent.click(screen.getByRole("radio", { name: messages.form.submissionsLimited }));
      const limit = screen.getByRole("textbox", { name: messages.form.submissionLimitCount });
      const maximum = new Intl.NumberFormat(locale).format(30_000);
      expect(
        screen.getByText(messages.form.submissionLimitRange.replace("{max}", maximum), {
          normalizer: (value) => value,
        }),
      ).not.toBeNull();
      fireEvent.change(limit, { target: { value: "30001" } });
      fireEvent.blur(limit);
      expect(screen.getByRole("alert").textContent).toBe(
        messages.form.submissionLimitInvalid.replace("{max}", maximum),
      );
    },
  );

  it("provides submission and one-line attribution copy in every locale", () => {
    for (const messages of Object.values(coreMessagesByLocale)) {
      expect(messages.form.poweredBy).toContain("{brand}");
      expect(messages.form.poweredBy).not.toContain("\n");
      expect(localizeCoreErrorMessage(messages, FORM_SUBMISSION_LIMIT_REACHED_MESSAGE)).toBe(
        messages.form.collectionClosedBody,
      );
      expect(localizeCoreErrorMessage(messages, FORM_SUBMISSION_KEY_CONFLICT_MESSAGE)).toBe(
        messages.form.submissionChanged,
      );
      for (const key of [
        "submitAnother",
        "collectionClosed",
        "collectionClosedDuringFill",
        "submissionSettings",
        "submissionLimitHint",
        "showSubmitAnotherHint",
        "submissionLimitInvalid",
        "submissionLimitRange",
        "saveSubmissionSettings",
      ] as const)
        expect(messages.form[key].trim()).not.toBe("");
      expect(messages.form.submissionLimitInvalid).toContain("{max}");
      expect(messages.form.submissionLimitRange).toContain("{max}");
    }
  });
});
