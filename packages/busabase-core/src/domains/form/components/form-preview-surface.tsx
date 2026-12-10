"use client";

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type {
  AssetAttachmentRef,
  FormFieldBindingVO,
  FormSubmitResultVO,
  FormVO,
} from "busabase-contract/types";
import { Button } from "kui/button";
import { cn } from "kui/utils";
import { CheckCircle2 } from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import { useCoreI18n, useCoreLocale, useIString } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import {
  FullscreenPreviewSurface,
  PreviewFullscreenButton,
  type PreviewFullscreenState,
} from "../../dashboard/components/preview-fullscreen";
import { useIsPublicShareVisitor } from "../../dashboard/visitor-context";
import { getFormConfigurationIssues } from "../utils/field-support";
import { FormBrandingFooter } from "./form-branding";
import { FormConfigurationNotice } from "./form-configuration-notice";
import { FormSandboxFrame } from "./form-sandbox-frame";
import { FormHeading, FormSignInNotice } from "./form-sign-in-notice";
import { GeneratedFormField } from "./generated-form-field";

const FORM_CARD_CLASS = "rounded-md border border-border bg-card dark:bg-secondary";

export const collectConfigurationIssues = (form: FormVO) => [
  ...new Set([
    ...(form.configurationIssues ?? []),
    ...getFormConfigurationIssues(form.boundFields, form.bindings),
  ]),
];

/**
 * Whether the agent's page itself is on screen, rather than the sign-in,
 * collection-closed, configuration or submitted panel that replaces it.
 * Shared with `FormDetailView`, whose tab row and toasts follow the same page.
 */
export const isCustomFrameShown = (
  form: FormVO,
  state: {
    atLimit: boolean;
    openedBeforeLimit: boolean;
    requiresSignIn: boolean;
    submitted: boolean;
  },
) =>
  Boolean(form.page.code) &&
  !state.submitted &&
  !state.requiresSignIn &&
  collectConfigurationIssues(form).length === 0 &&
  (!state.atLimit || state.openedBeforeLimit);

interface SubmitMutation {
  data?: FormSubmitResultVO;
  error: unknown;
  isError: boolean;
  isPending: boolean;
  isSuccess: boolean;
}

function SubmittedPanel({
  submit,
  canSubmitAnother,
  closed,
  onSubmitAnother,
}: {
  submit: SubmitMutation;
  canSubmitAnother: boolean;
  closed: boolean;
  onSubmitAnother: () => void;
}) {
  const messages = useCoreI18n();
  const isPublicShare = useIsPublicShareVisitor();
  return (
    <div className="px-6 py-16 text-center">
      <CheckCircle2 className="mx-auto text-merged" size={40} />
      <div className="mt-3 font-semibold text-base">{messages.form.submitted}</div>
      <p className="mt-2 text-muted-foreground text-sm">
        {submit.data?.status === "merged"
          ? messages.form.submissionMerged
          : messages.form.pendingReview}
      </p>
      {!isPublicShare ? (
        <p className="mt-1 font-mono text-muted-foreground/70 text-xs">
          {submit.data?.changeRequestId}
        </p>
      ) : null}
      {closed ? (
        <p className="mt-5 text-muted-foreground text-sm">{messages.form.collectionClosed}</p>
      ) : canSubmitAnother ? (
        <Button className="mt-5" onClick={onSubmitAnother} type="button">
          {messages.form.submitAnother}
        </Button>
      ) : null}
    </div>
  );
}

export function FormPreviewSurface({
  form,
  fullscreenState,
  onSubmit,
  onUploadAttachment,
  orpc,
  setValues,
  showToolbar = false,
  requiresSignIn = false,
  signInExpired = false,
  onSignIn,
  showBranding,
  onSubmitAnother,
  responseGeneration,
  atLimit,
  openedBeforeLimit,
  submit,
  values,
}: {
  form: FormVO;
  fullscreenState: PreviewFullscreenState;
  onSubmit: (values: Record<string, unknown>) => void;
  onUploadAttachment: (file: File) => Promise<AssetAttachmentRef>;
  orpc: BusabaseQueryUtils;
  setValues: Dispatch<SetStateAction<Record<string, unknown>>>;
  showToolbar?: boolean;
  requiresSignIn?: boolean;
  signInExpired?: boolean;
  onSignIn?: () => void;
  showBranding: boolean;
  onSubmitAnother: () => void;
  responseGeneration: number;
  /** No further response is accepted (server rejection or a full collection). */
  atLimit: boolean;
  /** This response was opened while the collection still had room. */
  openedBeforeLimit: boolean;
  submit: SubmitMutation;
  values: Record<string, unknown>;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const resolveIString = useIString();
  const hasCustomPage = Boolean(form.page.code);
  const targetFieldsBySlug = new Map(form.boundFields.map((field) => [field.slug, field]));
  const configurationIssues = collectConfigurationIssues(form);
  // A quota reached during an open response must not discard the user's answers.
  const showsCustomFrame = isCustomFrameShown(form, {
    atLimit,
    openedBeforeLimit,
    requiresSignIn,
    submitted: submit.isSuccess,
  });

  return (
    <FullscreenPreviewSurface
      aria-label={`${form.name} ${messages.form.tabForm}`}
      bodyClassName={cn(
        "flex flex-col overflow-hidden",
        showsCustomFrame ? "bg-background" : "bg-muted dark:bg-background",
      )}
      data-form-fullscreen={fullscreenState.fullscreen ? "true" : "false"}
      data-form-preview=""
      exitLabel={messages.airapp.exitFullscreen}
      fullscreenState={fullscreenState}
      toolbar={
        showToolbar ? (
          <div className="flex min-h-11 items-center justify-between gap-2 border-border/60 border-b px-4 py-2">
            <span className="font-medium text-muted-foreground text-xs">
              {messages.form.tabForm}
            </span>
            <PreviewFullscreenButton
              fullscreenState={fullscreenState}
              label={messages.airapp.enterFullscreen}
            />
          </div>
        ) : null
      }
    >
      <div
        className={cn("min-h-0 flex-1 overflow-auto", showsCustomFrame && "flex flex-col")}
        data-form-response-scroll=""
      >
        {submit.isSuccess ? (
          <SubmittedPanel
            canSubmitAnother={form.share.showSubmitAnother ?? false}
            closed={atLimit}
            onSubmitAnother={onSubmitAnother}
            submit={submit}
          />
        ) : atLimit && !openedBeforeLimit ? (
          <main className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 sm:py-8 lg:py-10">
            <section className={cn(FORM_CARD_CLASS, "px-5 py-5 sm:px-7")}>
              <FormHeading description={form.description} name={form.name} />
              <p className="font-medium text-base" role="status">
                {messages.form.collectionClosed}
              </p>
              <p className="mt-2 text-muted-foreground text-sm">
                {messages.form.collectionClosedBody}
              </p>
            </section>
          </main>
        ) : requiresSignIn ? (
          <main className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 sm:py-8 lg:py-10">
            <section className={cn(FORM_CARD_CLASS, "px-5 py-5 sm:px-7")}>
              <FormHeading description={form.description} name={form.name} />
              <FormSignInNotice onSignIn={onSignIn} />
            </section>
          </main>
        ) : hasCustomPage && configurationIssues.length > 0 ? (
          <div className="mx-auto w-full max-w-4xl px-4 py-6">
            <FormConfigurationNotice issues={configurationIssues} />
          </div>
        ) : hasCustomPage ? (
          // The agent's page owns its own look, so it gets the whole surface with
          // no preview frame, for members and visitors alike. Submit feedback is a
          // toast (see `FormDetailView`), since the host cannot draw inside the
          // page; the minimum height keeps a short window scrollable instead of
          // squashing the page.
          <FormSandboxFrame
            className="min-h-[30rem] flex-1"
            key={responseGeneration}
            onSubmit={onSubmit}
            page={form.page}
          />
        ) : (
          <main className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 sm:py-8 lg:py-10">
            <section className={cn(FORM_CARD_CLASS, "overflow-hidden")}>
              <div className="px-5 py-5 sm:px-7">
                <FormHeading description={form.description} name={form.name} />
                <FormConfigurationNotice issues={configurationIssues} />
                <div className="space-y-3">
                  {form.bindings.map((binding: FormFieldBindingVO) => {
                    const field = targetFieldsBySlug.get(binding.fieldSlug);
                    const label =
                      binding.label ?? (field ? resolveIString(field.name) : binding.fieldSlug);
                    return (
                      <GeneratedFormField
                        binding={binding}
                        field={field}
                        formNodeId={form.nodeId}
                        key={binding.inputName}
                        label={label}
                        onChange={(value) =>
                          setValues((current) => ({ ...current, [binding.inputName]: value }))
                        }
                        onUploadAttachment={onUploadAttachment}
                        orpc={orpc}
                        value={values[binding.inputName]}
                      />
                    );
                  })}
                </div>

                {signInExpired ? (
                  <FormSignInNotice expired onSignIn={onSignIn} />
                ) : atLimit ? (
                  <p className="mt-4 text-muted-foreground text-sm" role="alert">
                    {messages.form.collectionClosedDuringFill}
                  </p>
                ) : submit.isError ? (
                  <div
                    className="mt-4 rounded-md border border-rejected/35 bg-rejected/17 px-3 py-2 text-rejected-strong text-sm dark:text-rejected-soft"
                    role="alert"
                  >
                    {presentCoreError(messages, locale, submit.error, messages.form.submitFailed)}
                  </div>
                ) : null}

                <div className="mt-4 flex justify-end border-border/50 border-t pt-3">
                  <button
                    className="inline-flex h-9 min-w-28 items-center justify-center rounded-md bg-foreground px-4 font-medium text-background text-sm transition-colors hover:bg-foreground/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 disabled:opacity-60"
                    disabled={
                      submit.isPending || signInExpired || atLimit || configurationIssues.length > 0
                    }
                    onClick={() => onSubmit(values)}
                    type="button"
                  >
                    {submit.isPending ? messages.common.submitting : messages.common.submit}
                  </button>
                </div>
              </div>
            </section>
          </main>
        )}
      </div>
      {showBranding ? <FormBrandingFooter /> : null}
    </FullscreenPreviewSurface>
  );
}
