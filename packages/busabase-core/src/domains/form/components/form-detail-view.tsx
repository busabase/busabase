"use client";

import { ORPCError } from "@orpc/client";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  type ApiKeyPermissionLevel,
  hasApiKeyLevel,
} from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { AssetAttachmentRef } from "busabase-contract/types";
import { Button } from "kui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "kui/tabs";
import { Code2, Eye, Globe, Lock } from "lucide-react";
import { MULTIPART_UPLOAD_THRESHOLD } from "open-domains/attachments/utils";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import {
  PREVIEW_DETAIL_TAB_LIST_CLASS,
  PREVIEW_DETAIL_TAB_TRIGGER_CLASS,
  type PreviewFullscreenState,
} from "../../dashboard/components/preview-fullscreen";
import { NodeDetailSkeleton } from "../../dashboard/components/skeletons";
import { useWorkspacePermissionLevel } from "../../dashboard/components/split-submit-button";
import { completeAttachmentUpload } from "../../dashboard/helpers/attachment-upload";
import { uploadMultipartParts } from "../../dashboard/helpers/multipart-upload";
import { useIsAnonymousVisitor, useIsPublicShareVisitor } from "../../dashboard/visitor-context";
import { isFormNotConfiguredError } from "../utils/not-configured-error";
import { createFormResponseKey } from "../utils/response-key";
import {
  FORM_SIGN_IN_REQUIRED_ERROR_CODE,
  FORM_SIGN_IN_REQUIRED_MESSAGE,
  FORM_SUBMISSION_LIMIT_REACHED_ERROR_CODE,
  FORM_SUBMISSION_LIMIT_REACHED_MESSAGE,
} from "../utils/submission-errors";
import { FormDetailsSettings } from "./form-details-settings";
import { FormHelpSettings } from "./form-help-settings";
import { FormPreviewSurface, isCustomFrameShown } from "./form-preview-surface";
import { FormSetupDialog } from "./form-setup-dialog";
import { FormSubmissionSettings } from "./form-submission-settings";
import { usePublicFormSession } from "./public-form-session";

const isFormSignInRequiredError = (error: unknown) =>
  (error instanceof ORPCError && error.data?.errorCode === FORM_SIGN_IN_REQUIRED_ERROR_CODE) ||
  (error instanceof Error && error.message === FORM_SIGN_IN_REQUIRED_MESSAGE);

const isFormSubmissionLimitError = (error: unknown) =>
  (error instanceof ORPCError &&
    error.data?.errorCode === FORM_SUBMISSION_LIMIT_REACHED_ERROR_CODE) ||
  (error instanceof Error && error.message === FORM_SUBMISSION_LIMIT_REACHED_MESSAGE);

function useFormAttachmentUpload(orpc: BusabaseQueryUtils) {
  const create = useMutation(orpc.assets.createUploadUrl.mutationOptions());
  const confirm = useMutation(orpc.assets.confirm.mutationOptions());
  const createMultipart = useMutation(orpc.assets.createMultipartUpload.mutationOptions());
  const signParts = useMutation(orpc.assets.signMultipartParts.mutationOptions());
  const completeMultipart = useMutation(orpc.assets.completeMultipartUpload.mutationOptions());
  const abortMultipart = useMutation(orpc.assets.abortMultipartUpload.mutationOptions());
  return useCallback(
    async (file: File): Promise<AssetAttachmentRef> =>
      completeAttachmentUpload(
        {
          context: "form-field",
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          sizeBytes: file.size,
        },
        {
          createUploadUrl: (input) => create.mutateAsync(input),
          uploadBytes: async (requested) => {
            if (requested.uploadUrl.startsWith("/")) {
              const body = new FormData();
              body.append("file", file);
              body.append("storageKey", requested.storageKey);
              const response = await fetch(requested.uploadUrl, { body, method: "POST" });
              if (!response.ok) throw new Error(`Upload failed (${response.status})`);
              return;
            }
            const response = await fetch(requested.uploadUrl, {
              body: file,
              headers: { "content-type": file.type || "application/octet-stream" },
              method: "PUT",
            });
            if (!response.ok) throw new Error(`Upload failed (${response.status})`);
          },
          confirmUpload: (input) => confirm.mutateAsync(input),
          multipart: {
            abort: (input) => abortMultipart.mutateAsync(input),
            complete: (input) => completeMultipart.mutateAsync(input),
            create: (input) => createMultipart.mutateAsync(input),
            thresholdBytes: MULTIPART_UPLOAD_THRESHOLD,
            uploadParts: (created) =>
              uploadMultipartParts({
                file,
                signParts: (input) => signParts.mutateAsync(input),
                upload: created,
              }),
          },
        },
      ),
    [abortMultipart, completeMultipart, confirm, create, createMultipart, signParts],
  );
}

interface FormDetailViewProps {
  fullscreenState: PreviewFullscreenState;
  orpc: BusabaseQueryUtils;
  previewOnly?: boolean;
  slug: string | null;
  viewerPermissionLevel?: ApiKeyPermissionLevel;
}

/** Form detail editor, or a preview-only instance when hosted in the Side Panel. */
export function FormDetailView({
  fullscreenState,
  orpc,
  previewOnly = false,
  slug,
  viewerPermissionLevel,
}: FormDetailViewProps) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const formQuery = useQuery({
    ...orpc.forms.getByNode.queryOptions({ input: { nodeId: slug ?? "" } }),
    enabled: Boolean(slug),
    retry: false,
  });
  const submit = useMutation(orpc.forms.submit.mutationOptions());
  // A failed count refresh must not replace an already accepted response.
  const form = formQuery.isError && !submit.isSuccess ? null : (formQuery.data ?? null);
  const isNotConfigured = isFormNotConfiguredError(formQuery.error);
  const uploadAttachment = useFormAttachmentUpload(orpc);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [tab, setTab] = useState<"form" | "code" | "help">("form");
  const [isSetUpOpen, setIsSetUpOpen] = useState(false);
  const [responseGeneration, setResponseGeneration] = useState(0);
  const [acceptedCount, setAcceptedCount] = useState(0);
  const responseKey = useRef<string | null>(null);
  const responseBaseline = useRef<number | null>(null);
  const submitting = useRef(false);
  const responseOwner = useRef<string | null>(null);
  const responseIdentity = `${slug ?? ""}:${formQuery.data?.id ?? ""}`;
  const resetSubmit = submit.reset;
  useEffect(() => {
    responseOwner.current = responseIdentity;
    responseKey.current = null;
    responseBaseline.current = null;
    submitting.current = false;
    resetSubmit();
    setValues({});
    setAcceptedCount(0);
    setResponseGeneration(0);
  }, [resetSubmit, responseIdentity]);

  useEffect(() => {
    if (fullscreenState.fullscreen) setTab("form");
  }, [fullscreenState.fullscreen]);

  const isAnonymous = useIsAnonymousVisitor();
  const isPublicShare = useIsPublicShareVisitor();
  const publicSession = usePublicFormSession();
  const requiresSignIn =
    isPublicShare &&
    Boolean(form?.share.isPublic) &&
    !form?.share.anonymousSubmit &&
    !publicSession.isSignedIn;
  const signInExpired = isPublicShare && submit.isError && isFormSignInRequiredError(submit.error);
  const submissionLimitReached = submit.isError && isFormSubmissionLimitError(submit.error);
  // An uncertain HTTP result may already occupy the last slot. Let its same-key
  // retry ask the server for the existing receipt even after a count refetch.
  const allowSubmissionReplay =
    Boolean(responseKey.current) && (submit.isError || submit.isPending) && !submissionLimitReached;
  const atLimit =
    submissionLimitReached ||
    (!allowSubmissionReplay &&
      Boolean(
        form?.share.submitLimit != null &&
          Math.max(form.submissionCount, acceptedCount) >= form.share.submitLimit,
      ));
  // Whether this response opened while the collection still had room. A quota
  // reached mid-fill keeps the open answers; a full Form opens on the closed
  // panel instead. Re-read only when a new response (or another Form) starts.
  const responseSlot = `${form?.id ?? ""}:${responseGeneration}`;
  const [openedSlot, setOpenedSlot] = useState({ slot: responseSlot, beforeLimit: !atLimit });
  let openedBeforeLimit = openedSlot.beforeLimit;
  if (openedSlot.slot !== responseSlot) {
    openedBeforeLimit = !atLimit;
    setOpenedSlot({ slot: responseSlot, beforeLimit: openedBeforeLimit });
  }
  const hasCustomPage = Boolean(form?.page.code);
  const showsCustomFrame = Boolean(
    form &&
      isCustomFrameShown(form, {
        atLimit,
        openedBeforeLimit,
        requiresSignIn,
        submitted: submit.isSuccess,
      }),
  );
  const workspacePermissionLevel = useWorkspacePermissionLevel();
  const nodeQuery = useQuery({
    ...orpc.nodes.get.queryOptions({ input: { nodeId: slug ?? "", type: "form" } }),
    enabled: Boolean(slug) && !isAnonymous && !formQuery.isPending && !form,
    retry: false,
  });
  const resolvedNodePermissionLevel =
    viewerPermissionLevel ??
    (nodeQuery.data && "viewerPermissionLevel" in nodeQuery.data
      ? nodeQuery.data.viewerPermissionLevel
      : undefined);
  const canSetUp =
    !isAnonymous &&
    hasApiKeyLevel(resolvedNodePermissionLevel ?? workspacePermissionLevel, "manage");
  const setUpNode = nodeQuery.data && "node" in nodeQuery.data ? nodeQuery.data.node : null;
  const setUpNodeName = setUpNode?.name ?? slug ?? "";
  const setUpNodeDescription = setUpNode?.description ?? "";

  // A custom page runs in a sandbox the host cannot draw into, and it is never
  // told how its submit went. So its submit feedback floats above it as a toast;
  // a generated form keeps its inline notice next to the submit button. One id
  // per Form, so a retry replaces the previous toast instead of stacking.
  // sonner merges a call into the toast already holding that id, and keeps the
  // record after it closes, so each call spells out every field: one left off
  // would carry over from the last toast (a stale reason under the session
  // notice, or "Sign in again" on an ordinary failure).
  const submitToastId = `form-submit:${slug ?? ""}`;
  const onSignIn = publicSession.onSignIn;
  const showSignInExpiredToast = useCallback(() => {
    toast.error(messages.form.sessionExpired, {
      id: submitToastId,
      description: undefined,
      // The visitor has to act on this one; it stays until they sign in or close it.
      duration: Number.POSITIVE_INFINITY,
      action: onSignIn ? { label: messages.form.signInAgain, onClick: onSignIn } : undefined,
    });
  }, [messages, onSignIn, submitToastId]);
  const showCollectionClosedToast = useCallback(() => {
    toast.error(messages.form.collectionClosedDuringFill, {
      id: submitToastId,
      description: undefined,
      // Nothing more can be sent from this response; it stays until closed.
      duration: Number.POSITIVE_INFINITY,
      action: undefined,
    });
  }, [messages, submitToastId]);
  useEffect(() => () => void toast.dismiss(submitToastId), [submitToastId]);
  // The collection can fill while a custom page is open (a server rejection or
  // a refreshed count). The page cannot show that itself, so say it once here.
  const customPageClosed = showsCustomFrame && atLimit;
  useEffect(() => {
    if (customPageClosed) showCollectionClosedToast();
  }, [customPageClosed, showCollectionClosedToast]);

  const doSubmit = useCallback(
    async (payload: Record<string, unknown>) => {
      if (!slug || requiresSignIn || submitting.current || submit.isSuccess) return;
      if (signInExpired || atLimit) {
        // The custom page cannot see the toast was closed; resurface it rather
        // than silently ignoring the visitor's next click.
        if (hasCustomPage) {
          if (signInExpired) showSignInExpiredToast();
          else showCollectionClosedToast();
        }
        return;
      }
      submitting.current = true;
      const owner = responseOwner.current;
      try {
        if (!responseKey.current) {
          responseKey.current = createFormResponseKey();
          responseBaseline.current = Math.max(form?.submissionCount ?? 0, acceptedCount);
        }
        await submit.mutateAsync({
          nodeId: slug,
          values: payload,
          idempotencyKey: responseKey.current,
        });
        if (owner !== responseOwner.current) return;
        if (hasCustomPage) toast.dismiss(submitToastId);
        setAcceptedCount((count) => Math.max(count, (responseBaseline.current ?? 0) + 1));
        void formQuery.refetch();
      } catch (error) {
        // A retry keeps the response key, even when the first HTTP result was lost.
        if (owner !== responseOwner.current) return;
        submitting.current = false;
        // Pre-request failures have no mutation error for the generated page's
        // inline notice. Announce them here, and keep the next click retryable.
        if (!hasCustomPage && responseKey.current) return;
        if (isPublicShare && isFormSignInRequiredError(error)) {
          showSignInExpiredToast();
          return;
        }
        // A full collection is announced by the effect above once it re-renders.
        if (isFormSubmissionLimitError(error)) return;
        const detail = presentCoreError(messages, locale, error, messages.form.submitFailed);
        toast.error(messages.form.submitFailed, {
          id: submitToastId,
          description: detail === messages.form.submitFailed ? undefined : detail,
          duration: 8000,
          action: undefined,
        });
      }
    },
    [
      acceptedCount,
      atLimit,
      form?.submissionCount,
      formQuery,
      hasCustomPage,
      isPublicShare,
      locale,
      messages,
      requiresSignIn,
      showCollectionClosedToast,
      showSignInExpiredToast,
      signInExpired,
      slug,
      submit,
      submitToastId,
    ],
  );
  const submitAnother = () => {
    if (atLimit || !form?.share.showSubmitAnother) return;
    responseKey.current = null;
    responseBaseline.current = null;
    submitting.current = false;
    submit.reset();
    setValues({});
    setResponseGeneration((generation) => generation + 1);
  };

  if (formQuery.isPending) return <NodeDetailSkeleton variant="doc" />;

  if (formQuery.isError && !isNotConfigured && !submit.isSuccess) {
    return (
      <div className="mx-auto max-w-2xl px-6 py-16 text-center">
        <div className="font-semibold text-base">{messages.inbox.loadFailedTitle}</div>
        <p className="mt-2 text-muted-foreground text-sm">
          {presentCoreError(messages, locale, formQuery.error, messages.inbox.loadFailedBody)}
        </p>
        <Button
          className="mt-4"
          onClick={() => void formQuery.refetch()}
          type="button"
          variant="outline"
        >
          {messages.inbox.retry}
        </Button>
      </div>
    );
  }

  if (!form) {
    return (
      <div className="mx-auto max-w-2xl px-6 py-16 text-center">
        <div className="font-semibold text-base">{messages.form.notConfigured}</div>
        <p className="mt-2 text-muted-foreground text-sm">{messages.form.notConfiguredBody}</p>
        {canSetUp && !previewOnly ? (
          <>
            {nodeQuery.isError ? (
              <div className="mt-4 space-y-2" role="alert">
                <p className="text-destructive text-sm">{messages.form.setUpLoadFailed}</p>
                <Button
                  disabled={nodeQuery.isFetching}
                  onClick={() => void nodeQuery.refetch()}
                  type="button"
                  variant="outline"
                >
                  {messages.inbox.retry}
                </Button>
              </div>
            ) : null}
            <Button
              className="mt-4"
              disabled={!setUpNode?.id}
              onClick={() => setIsSetUpOpen(true)}
              type="button"
            >
              {messages.form.setUpCta}
            </Button>
            <FormSetupDialog
              nodeId={setUpNode?.id ?? ""}
              nodeName={setUpNodeName}
              nodeDescription={setUpNodeDescription}
              onCreated={() => void formQuery.refetch()}
              onOpenChange={setIsSetUpOpen}
              open={isSetUpOpen}
              orpc={orpc}
            />
          </>
        ) : isAnonymous || previewOnly ? null : (
          <p className="mt-3 text-muted-foreground text-xs">{messages.form.setUpNeedsManage}</p>
        )}
      </div>
    );
  }

  const preview = (
    <FormPreviewSurface
      form={form}
      key={`${form.id}-${responseGeneration}`}
      fullscreenState={fullscreenState}
      onSubmit={doSubmit}
      onUploadAttachment={uploadAttachment}
      orpc={orpc}
      setValues={setValues}
      showToolbar={previewOnly && !isAnonymous}
      requiresSignIn={requiresSignIn}
      signInExpired={signInExpired}
      onSignIn={publicSession.onSignIn}
      onSubmitAnother={submitAnother}
      responseGeneration={responseGeneration}
      showBranding={previewOnly || isAnonymous}
      atLimit={atLimit}
      openedBeforeLimit={openedBeforeLimit}
      submit={submit}
      values={values}
    />
  );

  if (previewOnly || isAnonymous) return preview;

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background">
      <Tabs
        className="flex min-h-0 flex-1 flex-col"
        onValueChange={(value) => setTab(value as "form" | "code" | "help")}
        value={fullscreenState.fullscreen ? "form" : tab}
      >
        {/* Identity moved to the topbar; what is left here is the local view
            switcher plus the one fact a Form owner needs at a glance and
            cannot read off the node name — who may see and submit it — and,
            for an agent-authored page, what that page is allowed to do. */}
        <header className="flex shrink-0 items-center gap-2 border-border/60 border-b px-4 py-2 md:px-6">
          <TabsList className={PREVIEW_DETAIL_TAB_LIST_CLASS}>
            <TabsTrigger className={PREVIEW_DETAIL_TAB_TRIGGER_CLASS} value="form">
              <Eye className="size-3.5" />
              {messages.form.tabForm}
            </TabsTrigger>
            <TabsTrigger className={PREVIEW_DETAIL_TAB_TRIGGER_CLASS} value="code">
              <Code2 className="size-3.5" />
              {messages.form.tabCode}
            </TabsTrigger>
            {canSetUp ? (
              <TabsTrigger className={PREVIEW_DETAIL_TAB_TRIGGER_CLASS} value="help">
                {messages.form.tabSettings}
              </TabsTrigger>
            ) : null}
          </TabsList>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-muted/60 px-2 py-0.5 text-muted-foreground text-xs">
            {form.share.isPublic ? <Globe size={11} /> : <Lock size={11} />}
            {form.share.isPublic
              ? form.share.anonymousSubmit
                ? messages.form.publicAnonymous
                : messages.form.publicLogin
              : messages.form.private}
          </span>
          {tab === "form" && showsCustomFrame ? (
            <span
              className="ml-auto min-w-0 truncate text-muted-foreground text-xs"
              title={messages.form.sandboxHint}
            >
              {messages.form.sandboxHint}
            </span>
          ) : null}
        </header>
        <TabsContent
          className="m-0 min-h-0 flex-1 data-[state=inactive]:hidden"
          forceMount
          value="form"
        >
          {preview}
        </TabsContent>
        <TabsContent className="m-0 min-h-0 flex-1 overflow-auto p-4 md:p-6" value="code">
          <div className="space-y-3">
            <p className="text-muted-foreground text-xs">{messages.form.codeReviewHint}</p>
            {form.page.code ? (
              <div>
                <div className="mb-1 font-mono text-muted-foreground text-xs uppercase">
                  {messages.form.pageSource}
                </div>
                <pre className="max-h-[32rem] overflow-auto rounded-md border border-border/60 bg-muted/20 p-3 text-xs">
                  <code>{form.page.code}</code>
                </pre>
              </div>
            ) : (
              <div className="rounded-md border border-border/60 bg-muted/20 p-4 text-muted-foreground text-sm">
                {messages.form.noCustomPage}
              </div>
            )}
            <div>
              <div className="mb-1 font-mono text-muted-foreground text-xs uppercase">
                {messages.form.fieldBindings}
              </div>
              <pre className="max-h-64 overflow-auto rounded-md border border-border/60 bg-muted/20 p-3 text-xs">
                <code>{JSON.stringify(form.bindings, null, 2)}</code>
              </pre>
            </div>
          </div>
        </TabsContent>
        {canSetUp ? (
          <TabsContent
            forceMount
            className="m-0 min-h-0 flex-1 space-y-5 overflow-auto p-4 md:p-6 data-[state=inactive]:hidden"
            value="help"
          >
            <FormDetailsSettings
              key={`details-${form.id}`}
              form={form}
              orpc={orpc}
              onSaved={() => formQuery.refetch({ throwOnError: true })}
            />
            <FormHelpSettings
              key={form.id}
              form={form}
              orpc={orpc}
              onSaved={() => formQuery.refetch({ throwOnError: true })}
            />
            <FormSubmissionSettings
              key={`submission-${form.id}`}
              form={form}
              orpc={orpc}
              onSaved={() => formQuery.refetch({ throwOnError: true })}
            />
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
