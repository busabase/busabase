import { skipToken, useMutation, useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { CheckCircle2, Send } from "lucide-react-native";
import { useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import {
  NativeActionBar,
  NativeEmptyState,
  NativeErrorState,
  NativeInlineError,
  NativeLoadingState,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useI18n } from "~/i18n";
import { radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { buildFormSubmissionValues, hasMissingRequiredFormValue } from "../utils/form-fields";
import {
  isFormAtLimit,
  isFormSubmissionLimitError,
  newFormResponseKey,
} from "../utils/form-submit-state";
import { GeneratedFormField } from "./GeneratedFormField";

function FormNodeDetailContent() {
  const params = useLocalSearchParams<{ nodeId?: string }>();
  const nodeId = typeof params.nodeId === "string" ? params.nodeId : "";
  const buda = useBusabaseOrpc();
  const tokens = useTokens();
  const { t } = useI18n();
  const [values, setValues] = useState<Record<string, unknown>>({});
  // Responses this device saw accepted, and the key that makes a retried send
  // land on the same response instead of a second one.
  const [acceptedCount, setAcceptedCount] = useState(0);
  const responseKey = useRef<string | null>(null);

  const formQuery = useQuery(
    buda && nodeId
      ? { ...buda.orpc.forms.getByNode.queryOptions({ input: { nodeId } }), retry: false }
      : { queryKey: ["no-connection", "form", nodeId], queryFn: skipToken },
  );
  const submitMutation = useMutation({
    ...(buda
      ? buda.orpc.forms.submit.mutationOptions()
      : {
          mutationFn: async () => {
            throw new Error("Not connected");
          },
        }),
  });
  const form = formQuery.data ?? null;
  const fieldsBySlug = useMemo(
    () => new Map(form?.boundFields.map((field) => [field.slug, field]) ?? []),
    [form?.boundFields],
  );
  const missingRequired = useMemo(
    () => (form ? hasMissingRequiredFormValue(form.bindings, values) : false),
    [form, values],
  );
  const limitError = submitMutation.isError && isFormSubmissionLimitError(submitMutation.error);
  const atLimit = limitError || (form ? isFormAtLimit(form, acceptedCount) : false);
  const submitted = submitMutation.isSuccess;
  // A full Form opens on the closed notice; a quota reached mid-fill keeps the answers.
  const closedOnOpen = Boolean(form) && atLimit && !submitted && !limitError;
  const canFill = Boolean(form) && !submitted && !closedOnOpen && (form?.bindings.length ?? 0) > 0;

  const submit = () => {
    if (!buda || !form || missingRequired || atLimit) return;
    responseKey.current ??= newFormResponseKey();
    const baseline = form.submissionCount;
    submitMutation.mutate(
      {
        nodeId,
        values: buildFormSubmissionValues(form.bindings, fieldsBySlug, values),
        idempotencyKey: responseKey.current,
      },
      {
        onSuccess: () => {
          setAcceptedCount((count) => Math.max(count, baseline + 1));
          void formQuery.refetch();
        },
      },
    );
  };
  const submitAnother = () => {
    if (atLimit || !form?.share.showSubmitAnother) return;
    responseKey.current = null;
    submitMutation.reset();
    setValues({});
  };

  return (
    <DrawerScaffold
      title={form?.name ?? t.formView.title}
      subtitle={form?.description || undefined}
      contentWidth="readable"
      refreshing={formQuery.isRefetching}
      onRefresh={() => void formQuery.refetch()}
      footer={
        canFill && !limitError ? (
          <NativeActionBar>
            <Button
              fullWidth
              label={t.formView.submit}
              loading={submitMutation.isPending}
              disabled={missingRequired}
              leadingIcon={<Send size={18} color={tokens.primaryForeground} />}
              onPress={submit}
            />
          </NativeActionBar>
        ) : undefined
      }
    >
      {formQuery.isLoading ? <NativeLoadingState label={t.formView.loading} /> : null}
      {formQuery.error ? (
        <NativeErrorState
          message={formQuery.error.message}
          onRetry={() => void formQuery.refetch()}
        />
      ) : null}
      {!formQuery.isLoading && !formQuery.error && !form ? (
        <NativeEmptyState
          title={t.formView.notConfigured}
          description={t.formView.notConfiguredBody}
        />
      ) : null}

      {form && submitted ? (
        <View style={styles.submitted}>
          <CheckCircle2 size={36} color={tokens.merged.text} />
          <Text style={[typography.h2, { color: tokens.foreground }]}>{t.formView.submitted}</Text>
          <Text style={[typography.small, styles.center, { color: tokens.mutedForeground }]}>
            {submitMutation.data?.status === "merged"
              ? t.formView.submissionMerged
              : t.formView.pendingReview}
          </Text>
          {atLimit ? (
            <Text style={[typography.small, styles.center, { color: tokens.mutedForeground }]}>
              {t.formView.collectionClosed}
            </Text>
          ) : form.share.showSubmitAnother ? (
            <Button label={t.formView.submitAnother} onPress={submitAnother} />
          ) : null}
        </View>
      ) : null}

      {closedOnOpen ? (
        <NativeEmptyState
          title={t.formView.collectionClosed}
          description={t.formView.collectionClosedBody}
        />
      ) : null}

      {form && !submitted && !closedOnOpen ? (
        form.bindings.length > 0 ? (
          <View
            style={[styles.formPanel, { backgroundColor: tokens.card, borderColor: tokens.border }]}
          >
            {form.bindings.map((binding, index) => (
              <GeneratedFormField
                key={binding.inputName}
                binding={binding}
                field={fieldsBySlug.get(binding.fieldSlug)}
                last={index === form.bindings.length - 1 && !submitMutation.error}
                value={values[binding.inputName]}
                onChange={(value) =>
                  setValues((current) => ({ ...current, [binding.inputName]: value }))
                }
              />
            ))}
            {limitError ? (
              <View style={[styles.errorWrap, { borderColor: tokens.border }]}>
                <Text style={[typography.small, { color: tokens.mutedForeground }]}>
                  {t.formView.collectionClosedDuringFill}
                </Text>
              </View>
            ) : submitMutation.error ? (
              <View style={[styles.errorWrap, { borderColor: tokens.border }]}>
                <NativeInlineError
                  message={submitMutation.error.message}
                  onReset={() => submitMutation.reset()}
                />
              </View>
            ) : null}
          </View>
        ) : (
          <NativeEmptyState title={t.formView.noFields} />
        )
      ) : null}
    </DrawerScaffold>
  );
}

export function FormNodeDetailScreen() {
  return (
    <ConnectionGuard>
      <FormNodeDetailContent />
    </ConnectionGuard>
  );
}

const styles = StyleSheet.create({
  formPanel: {
    marginHorizontal: spacing[5],
    marginTop: spacing[5],
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    overflow: "hidden",
  },
  errorWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing[4],
    paddingVertical: spacing[3],
  },
  submitted: {
    alignItems: "center",
    gap: spacing[3],
    paddingHorizontal: spacing[5],
    paddingVertical: spacing[10],
  },
  center: { textAlign: "center" },
});
