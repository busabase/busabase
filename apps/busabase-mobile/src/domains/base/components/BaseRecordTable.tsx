import { getRecordTitle } from "busabase-core/dashboard/change-request";
import { iStringParse } from "openlib/i18n/i-string";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { NativeSection } from "~/components/native-screen";
import { fmt, useI18n } from "~/i18n";
import { typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import type { BaseDetailController } from "../hooks/use-base-detail-controller";
import { LinkedRecordsProvider } from "../hooks/use-linked-record-titles";
import { collectRelationRecordIds } from "../utils/relation-ids";
import { FieldValue } from "./FieldValue";

const FIRST_COLUMN_WIDTH = 180;
const COLUMN_WIDTH = 140;

interface Props {
  fields: BaseDetailController["previewFields"];
  records: BaseDetailController["records"];
  /** Rows only: a group's own header already carries the name and the count. */
  bare?: boolean;
  onOpenRecord: (recordId: string) => void;
}

export function BaseRecordTable({ fields, records, bare, onOpenRecord }: Props) {
  const tokens = useTokens();
  const { t } = useI18n();
  const linkedRecordIds = collectRelationRecordIds(
    records.map((record) => record.headCommit.payload),
    fields,
  );

  return (
    <NativeSection
      title={bare ? undefined : t.recordView.tableSection}
      caption={fmt(t.recordView.fieldCount, { count: fields.length })}
    >
      <LinkedRecordsProvider ids={linkedRecordIds}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator
          style={styles.tableScroll}
          contentContainerStyle={styles.tableContent}
        >
          <View>
            <View style={[styles.tableHeader, { borderColor: tokens.border }]}>
              <Text
                style={[typography.caption, styles.firstCell, { color: tokens.mutedForeground }]}
              >
                {t.recordView.titleColumn.toUpperCase()}
              </Text>
              {fields.map((field) => (
                <Text
                  key={field.id}
                  numberOfLines={1}
                  style={[typography.caption, styles.cell, { color: tokens.mutedForeground }]}
                >
                  {iStringParse(field.name).toUpperCase()}
                </Text>
              ))}
            </View>
            {records.map((record, index) => (
              <Pressable
                key={record.id}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.tableRow,
                  index === records.length - 1 ? styles.tableRowLast : null,
                  { borderColor: tokens.border, opacity: pressed ? 0.7 : 1 },
                ]}
                onPress={() => onOpenRecord(record.id)}
              >
                <Text
                  numberOfLines={1}
                  style={[typography.bodyEm, styles.firstCell, { color: tokens.foreground }]}
                >
                  {getRecordTitle(record)}
                </Text>
                {fields.map((field) => (
                  <View key={field.id} style={styles.cell}>
                    <FieldValue
                      field={field}
                      fieldUsers={record.fieldUsers}
                      computed={record.computedFields?.[field.slug]}
                      value={record.headCommit.payload[field.slug]}
                      interactive={false}
                    />
                  </View>
                ))}
              </Pressable>
            ))}
          </View>
        </ScrollView>
      </LinkedRecordsProvider>
    </NativeSection>
  );
}

const styles = StyleSheet.create({
  tableScroll: { flexGrow: 0 },
  tableContent: { paddingLeft: 14 },
  tableHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 8,
    paddingRight: 20,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tableRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
    paddingVertical: 8,
    paddingRight: 20,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tableRowLast: { borderBottomWidth: 0 },
  firstCell: { width: FIRST_COLUMN_WIDTH },
  cell: { width: COLUMN_WIDTH, overflow: "hidden" },
});
