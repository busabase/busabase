import type { ChangeRequestVO, OperationVO } from "busabase-contract/types";
import {
  getOperationFieldChanges,
  type OperationFieldChange,
} from "busabase-core/dashboard/operation-diff";
import { compareLines, foldUnchanged } from "busabase-core/domains/doc/utils/line-changes";
import { coreMessagesEn } from "busabase-core/i18n/messages";
import { dashboardZhCN } from "busabase-core/i18n/zh-CN";
import { iStringParse } from "openlib/i18n/i-string";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { FieldValue } from "~/domains/base/components/FieldValue";
import { fmt, useI18n } from "~/i18n";
import { radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

const MARKS = { added: "+", removed: "−", same: "" } as const;

/** A document's old and new text, reduced to the lines that are different. */
function TextLines({ after, before }: { after: string; before: string }) {
  const tokens = useTokens();
  const { locale } = useI18n();
  const { operationDiff } = locale === "zh-CN" ? dashboardZhCN : coreMessagesEn;
  const fills = { added: `${tokens.merged.base}22`, removed: `${tokens.rejected.base}22` };
  return (
    <View style={[styles.lines, { borderColor: tokens.border }]}>
      {foldUnchanged(compareLines(before, after)).map((line, index) =>
        line.kind === "folded" ? (
          <Text
            // biome-ignore lint/suspicious/noArrayIndexKey: the list is rebuilt as a whole
            key={index}
            style={[typography.small, styles.line, { color: tokens.mutedForeground }]}
          >
            {fmt(operationDiff.unchangedLines, { count: line.count })}
          </Text>
        ) : (
          <View
            accessibilityLabel={
              line.kind === "same"
                ? line.text
                : `${line.kind === "added" ? operationDiff.after : operationDiff.before}: ${line.text}`
            }
            accessible
            // biome-ignore lint/suspicious/noArrayIndexKey: the list is rebuilt as a whole
            key={index}
            style={[
              styles.line,
              styles.marked,
              line.kind === "same" ? null : { backgroundColor: fills[line.kind] },
            ]}
          >
            <Text style={[typography.body, styles.mark, { color: tokens.mutedForeground }]}>
              {MARKS[line.kind]}
            </Text>
            <Text style={[typography.body, styles.text, { color: tokens.foreground }]}>
              {line.text || " "}
            </Text>
          </View>
        ),
      )}
    </View>
  );
}

const asText = (value: unknown) => (typeof value === "string" ? value : "");

function FieldChange({
  change: { afterValue, beforeValue, label, slug, status },
  changeRequest,
}: {
  change: OperationFieldChange;
  changeRequest: ChangeRequestVO;
}) {
  const field = changeRequest.base?.fields.find((candidate) => candidate.slug === slug);
  return (
    <LabelledValue label={label}>
      {status === "changed" ? (
        <View style={styles.before}>
          <FieldValue field={field} interactive={false} value={beforeValue} />
        </View>
      ) : null}
      <FieldValue field={field} highlight interactive={false} value={afterValue} />
    </LabelledValue>
  );
}

function LabelledValue({ children, label }: { children: ReactNode; label: string }) {
  const tokens = useTokens();
  return (
    <View style={styles.field}>
      <Text style={[typography.small, { color: tokens.mutedForeground }]}>{label}</Text>
      {children}
    </View>
  );
}

export const isRemoval = ({ operation }: Pick<OperationVO, "operation">) =>
  operation.endsWith("_delete") || operation.endsWith("_delete_field");

/** What goes away with a record, so nobody agrees to losing something they did not see. */
function RemovedRecord({
  changeRequest,
  operation,
}: {
  changeRequest: ChangeRequestVO;
  operation: OperationVO;
}) {
  const values = operation.baseFields ?? operation.headCommit.payload;
  const fields = (changeRequest.base?.fields ?? []).filter(
    ({ slug }) => values[slug] !== undefined && values[slug] !== null && values[slug] !== "",
  );
  return fields.map((field) => (
    <LabelledValue key={field.slug} label={iStringParse(field.name)}>
      <View style={styles.before}>
        <FieldValue field={field} interactive={false} value={values[field.slug]} />
      </View>
    </LabelledValue>
  ));
}

/** What one operation would change: before and after, ready to say yes to. */
export function ChangesPreview({
  changeRequest,
  operation,
}: {
  changeRequest: ChangeRequestVO;
  operation: OperationVO;
}) {
  const tokens = useTokens();
  const { locale, t } = useI18n();
  if (operation.operation === "record_delete") {
    return <RemovedRecord changeRequest={changeRequest} operation={operation} />;
  }
  const changes = getOperationFieldChanges(
    changeRequest,
    operation,
    locale === "zh-CN" ? dashboardZhCN : coreMessagesEn,
  );
  if (changes.length === 0) {
    // Its name says it all: something is deleted, moved or restored.
    if (!/_(create|update)$/.test(operation.operation)) return null;
    return (
      <Text style={[typography.small, { color: tokens.mutedForeground }]}>
        {operation.baseFields ? t.recordView.sameAsNow : t.recordView.noFieldValues}
      </Text>
    );
  }
  return changes.map((change) =>
    operation.operation === "doc_update" && change.slug === "body" ? (
      change.status === "added" ? (
        // The text it replaces is not known, so nothing can be marked as new.
        <Text key={change.slug} selectable style={[typography.body, { color: tokens.foreground }]}>
          {asText(change.afterValue)}
        </Text>
      ) : (
        <TextLines
          after={asText(change.afterValue)}
          before={asText(change.beforeValue)}
          key={change.slug}
        />
      )
    ) : (
      <FieldChange change={change} changeRequest={changeRequest} key={change.slug} />
    ),
  );
}

const styles = StyleSheet.create({
  before: { opacity: 0.6 },
  field: { gap: 2, paddingVertical: spacing[1] },
  line: { paddingHorizontal: spacing[2], paddingVertical: 2 },
  lines: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  mark: { textAlign: "center", width: 12 },
  marked: { flexDirection: "row", gap: spacing[2] },
  text: { flex: 1 },
});
