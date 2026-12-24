import type { BaseFieldVO, LookupComputedVO, UserRefVO } from "busabase-contract/types";
import { iStringParse } from "openlib/i18n/i-string";
import { StyleSheet, Text, View } from "react-native";
import { NativeRow } from "~/components/native-screen";
import { useI18n } from "~/i18n";
import { typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { getFieldTypeLabel } from "../utils/field-type-label";
import { FieldValue } from "./FieldValue";

interface FieldListProps {
  fields: Record<string, unknown>;
  definitions?: BaseFieldVO[];
  /** `RecordVO.fieldUsers` — lets people-typed cells render names, not ids. */
  fieldUsers?: Record<string, UserRefVO>;
  /** `RecordVO.computedFields` — what each `lookup` cell resolved to. */
  computedFields?: Record<string, LookupComputedVO>;
  /** Highlight values as proposed (new) values in a change request diff. */
  highlight?: boolean;
  interactive?: boolean;
  limitToDefinitions?: boolean;
  variant?: "rows" | "compact" | "grouped";
}

export function FieldList({
  fields,
  definitions = [],
  fieldUsers,
  computedFields,
  highlight,
  interactive = true,
  limitToDefinitions,
  variant = "rows",
}: FieldListProps) {
  const tokens = useTokens();
  const { t } = useI18n();
  const definitionBySlug = new Map(definitions.map((definition) => [definition.slug, definition]));
  const orderedSlugs = [
    ...definitions.map((definition) => definition.slug).filter((slug) => slug in fields),
    ...(limitToDefinitions
      ? []
      : Object.keys(fields).filter((slug) => !definitionBySlug.has(slug))),
  ];
  const items = orderedSlugs.filter((slug) => fields[slug] !== undefined);

  if (items.length === 0) {
    if (variant === "compact" || variant === "grouped") {
      return (
        <Text style={[typography.small, { color: tokens.mutedForeground }]}>
          {t.recordView.noFieldValues}
        </Text>
      );
    }
    return <NativeRow title={t.recordView.noFieldValues} last />;
  }

  if (variant === "compact") {
    return (
      <View style={styles.compactList}>
        {items.map((slug) => {
          const label = iStringParse(definitionBySlug.get(slug)?.name ?? slug);
          const field = definitionBySlug.get(slug);

          return (
            <View key={slug} style={styles.compactRow}>
              <Text
                numberOfLines={1}
                style={[typography.caption, styles.compactLabel, { color: tokens.mutedForeground }]}
              >
                {label}
              </Text>
              <View style={styles.compactValue}>
                <FieldValue
                  field={field}
                  fieldUsers={fieldUsers}
                  computed={computedFields?.[slug]}
                  value={fields[slug]}
                  highlight={highlight}
                  interactive={interactive}
                />
              </View>
            </View>
          );
        })}
      </View>
    );
  }

  if (variant === "grouped") {
    return (
      <View>
        {items.map((slug, index) => {
          const label = iStringParse(definitionBySlug.get(slug)?.name ?? slug);
          const field = definitionBySlug.get(slug);

          return (
            <View
              key={slug}
              style={[
                styles.groupedRow,
                index !== items.length - 1 && {
                  borderBottomWidth: StyleSheet.hairlineWidth,
                  borderColor: tokens.border,
                },
              ]}
            >
              <Text
                numberOfLines={1}
                style={[typography.caption, styles.groupedLabel, { color: tokens.mutedForeground }]}
              >
                {label}
              </Text>
              <FieldValue
                field={field}
                fieldUsers={fieldUsers}
                computed={computedFields?.[slug]}
                value={fields[slug]}
                highlight={highlight}
                interactive={interactive}
              />
            </View>
          );
        })}
      </View>
    );
  }

  return (
    <>
      {items.map((slug, index) => {
        const label = iStringParse(definitionBySlug.get(slug)?.name ?? slug);
        const field = definitionBySlug.get(slug);

        return (
          <NativeRow
            key={slug}
            title={label}
            subtitle={field ? getFieldTypeLabel(field.type) : slug}
            last={index === items.length - 1}
            meta={highlight ? t.recordView.proposed : undefined}
          >
            <FieldValue
              field={field}
              fieldUsers={fieldUsers}
              computed={computedFields?.[slug]}
              value={fields[slug]}
              highlight={highlight}
              interactive={interactive}
            />
          </NativeRow>
        );
      })}
    </>
  );
}

const styles = StyleSheet.create({
  compactList: { gap: 8 },
  compactRow: { gap: 3 },
  compactLabel: { textTransform: "uppercase" },
  compactValue: { minWidth: 0 },
  groupedRow: { paddingHorizontal: 14, paddingVertical: 10, gap: 6 },
  groupedLabel: { minWidth: 0, textTransform: "uppercase" },
});
