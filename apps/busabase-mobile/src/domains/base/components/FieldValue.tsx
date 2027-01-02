import type { BaseFieldVO, LookupComputedVO, UserRefVO } from "busabase-contract/types";
import { choiceUsesDarkText, getChoicePreset } from "busabase-core/base/choice-colors";
import { describeDateFieldValue, getDateFieldOptions } from "busabase-core/base/date-value";
import {
  getMemberIds,
  isFileFieldType,
  isFolderFieldType,
  isPeopleFieldType,
} from "busabase-core/base/field-types";
import { getFieldChipEntries, getFieldPreviewText } from "busabase-core/dashboard/field";
import { stripHtmlTags } from "busabase-core/dashboard/html";
import { lookupDisplayField, lookupItemValue } from "busabase-core/dashboard/lookup";
import { useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { CollapsedMarkdown } from "~/components/MarkdownView";
import { MemberChip } from "~/domains/people/components/MemberChip";
import { stringifyFieldValue } from "~/domains/review/utils/busabase-display";
import { fmt, useI18n } from "~/i18n";
import { radius, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { AttachmentValue } from "./AttachmentValue";
import { HtmlFieldValue } from "./HtmlFieldValue";
import { RelationFieldValue } from "./RelationFieldValue";

const LONG_TEXT_TYPES = new Set(["longtext", "markdown", "ai_summary"]);
// Types whose text the web formats from the field's options (currency, formula
// output, lookup rollups) rather than printing the raw value.
const FORMATTED_TEXT_TYPES = new Set(["number", "formula", "lookup"]);
const LONG_TEXT_THRESHOLD = 180;
const COLLAPSED_LINES = 4;

interface FieldValueProps {
  field?: BaseFieldVO;
  value: unknown;
  /**
   * People named by this record's `member` / `created_by` / `updated_by` cells
   * (`RecordVO.fieldUsers`, resolved by the server). Without it those cells fall
   * back to an id-derived label — which is all a public/Embed surface ever gets.
   */
  fieldUsers?: Record<string, UserRefVO>;
  /** Render the value as a proposed (new) value — used in change request diffs. */
  highlight?: boolean;
  /** Disable nested controls when the value is rendered inside a tappable row. */
  interactive?: boolean;
  /** `RecordVO.computedFields[slug]` for a `lookup` cell: its target field and status. */
  computed?: LookupComputedVO;
}

function getLinkHref(field: BaseFieldVO | undefined, value: unknown): string | null {
  if (!field || typeof value !== "string" || !value) {
    return null;
  }
  if (field.type === "url" || field.type === "embed") {
    return value;
  }
  if (field.type === "email") {
    return `mailto:${value}`;
  }
  if (field.type === "phone") {
    return `tel:${value}`;
  }
  return null;
}

export function FieldValue({
  field,
  value,
  fieldUsers,
  highlight,
  interactive = true,
  computed,
}: FieldValueProps) {
  const tokens = useTokens();
  const { t, locale } = useI18n();
  const [expanded, setExpanded] = useState(false);

  // People render as named chips, never as the raw ids `stringifyFieldValue`
  // would join — "local-editor, local-viewer" tells a phone user nothing.
  if (field && isPeopleFieldType(field.type)) {
    const ids = getMemberIds(value);
    if (ids.length === 0) {
      return <Text style={[typography.body, { color: tokens.mutedForeground }]}>—</Text>;
    }
    return (
      <View style={styles.chips}>
        {ids.map((id: string) => (
          <MemberChip key={id} id={id} user={fieldUsers?.[id]} within={!interactive} />
        ))}
      </View>
    );
  }

  if (field?.type === "relation") {
    return <RelationFieldValue value={value} interactive={interactive} />;
  }

  if (field?.type === "lookup" && computed) {
    return (
      <LookupValue
        field={field}
        computed={computed}
        fieldUsers={fieldUsers}
        interactive={interactive}
      />
    );
  }

  if (field?.type === "html" && typeof value === "string" && value.trim()) {
    if (interactive) return <HtmlFieldValue html={value} />;
    return (
      <Text numberOfLines={1} style={[typography.body, { color: tokens.foreground }]}>
        {stripHtmlTags(value) || "-"}
      </Text>
    );
  }

  if (field && isFileFieldType(field.type)) {
    return (
      <AttachmentValue
        value={value}
        interactive={interactive}
        drive={isFolderFieldType(field.type)}
      />
    );
  }

  if (field?.type === "checkbox") {
    const checked = value === true || value === "true";
    return (
      <Text style={[typography.body, { color: checked ? tokens.success : tokens.mutedForeground }]}>
        {checked ? t.common.yes : t.common.no}
      </Text>
    );
  }

  // Unparseable date text falls through to the raw string below rather than vanishing.
  if (field?.type === "date" && describeDateFieldValue(value)) {
    return <DateValue field={field} value={value} highlight={highlight} compact={!interactive} />;
  }

  const chips = field ? getFieldChipEntries(field, value) : [];
  if (chips.length > 0) {
    return (
      <View style={styles.chips}>
        {chips.map((chip, index) => (
          <ChoiceChip key={`${chip.label}-${index}`} label={chip.label} color={chip.color} />
        ))}
      </View>
    );
  }

  const href = getLinkHref(field, value);
  if (href) {
    if (!interactive) {
      return (
        <Text numberOfLines={1} style={[typography.body, { color: tokens.foreground }]}>
          {String(value)}
        </Text>
      );
    }
    return (
      <Pressable
        accessibilityRole="link"
        onPress={() => void Linking.openURL(href).catch(() => undefined)}
      >
        <Text style={[typography.body, styles.link, { color: tokens.primary }]}>
          {String(value)}
        </Text>
      </Pressable>
    );
  }

  const text =
    field && FORMATTED_TEXT_TYPES.has(field.type)
      ? getFieldPreviewText(field, value, undefined, locale)
      : stringifyFieldValue(value);
  if (!text) {
    return <Text style={[typography.body, { color: tokens.mutedForeground }]}>-</Text>;
  }

  const isLong = LONG_TEXT_TYPES.has(field?.type ?? "") || text.length > LONG_TEXT_THRESHOLD;
  const valueText = (
    <Text
      numberOfLines={isLong && !expanded ? COLLAPSED_LINES : undefined}
      style={[
        typography.body,
        highlight
          ? [styles.highlight, { backgroundColor: tokens.primaryMuted, color: tokens.foreground }]
          : { color: tokens.foreground },
      ]}
    >
      {text}
    </Text>
  );

  if (!isLong || !interactive) {
    return valueText;
  }

  // A markdown field on the record screen reads as formatted text, as on web —
  // not as its `**` and `#` symbols.
  const body =
    field?.type === "markdown" ? (
      <CollapsedMarkdown collapsed={!expanded} maxHeight={COLLAPSED_LINES * 22}>
        {text}
      </CollapsedMarkdown>
    ) : (
      valueText
    );

  return (
    <View style={styles.longText}>
      {body}
      <Text
        accessibilityRole="button"
        onPress={() => setExpanded((current) => !current)}
        style={[typography.small, styles.expandText, { color: tokens.primary }]}
      >
        {expanded ? t.recordView.showLess : t.recordView.showMore}
      </Text>
    </View>
  );
}

/**
 * A `date` field value, read the same by every teammate: a day value is that
 * day everywhere; a date-time value is shown in the field's pinned zone (else
 * the device's), with a "+1"/"-1" when that lands on a different day than the
 * writer typed, and the writer's / reader's own wall time underneath.
 */
function DateValue({
  field,
  value,
  highlight,
  compact,
}: {
  field: BaseFieldVO;
  value: unknown;
  highlight?: boolean;
  /** Dense cells (table, gallery): one line; the extra context moves to the a11y hint. */
  compact?: boolean;
}) {
  const tokens = useTokens();
  const { t, locale } = useI18n();
  const display = describeDateFieldValue(value, {
    locale,
    options: getDateFieldOptions(field.options),
  });
  if (!display) {
    return null;
  }
  const shift = display.dayShift > 0 ? `+${display.dayShift}` : String(display.dayShift);
  const secondary = [
    display.enteredAs ? fmt(t.dateField.enteredAs, { value: display.enteredAs }) : null,
    display.readerLocal ? fmt(t.dateField.yourLocalTime, { value: display.readerLocal }) : null,
  ].filter((line): line is string => line !== null);

  return (
    <View style={styles.dateValue}>
      <Text
        numberOfLines={compact ? 1 : undefined}
        accessibilityHint={secondary.length > 0 ? secondary.join(". ") : undefined}
        style={[
          typography.body,
          highlight
            ? [styles.highlight, { backgroundColor: tokens.primaryMuted, color: tokens.foreground }]
            : { color: tokens.foreground },
        ]}
      >
        {display.text}
        {display.dayShift !== 0 ? (
          <Text
            accessibilityLabel={fmt(t.dateField.dayShiftHint, { shift })}
            style={[typography.small, { color: tokens.mutedForeground }]}
          >
            {` ${shift}`}
          </Text>
        ) : null}
      </Text>
      {(compact ? [] : secondary).map((line) => (
        <Text key={line} style={[typography.small, { color: tokens.mutedForeground }]}>
          {line}
        </Text>
      ))}
    </View>
  );
}

/**
 * A select / multiselect option, in its color — the same HEX the web badge uses
 * (`getChoicePreset` also maps older named colors to their preset), with black or
 * white text picked by the shared contrast rule. No color → the neutral chip.
 */
function ChoiceChip({ label, color }: { label: string; color?: string }) {
  const tokens = useTokens();
  const hex = getChoicePreset(color);
  return (
    <View
      style={[
        styles.chip,
        hex
          ? { backgroundColor: hex, borderColor: hex }
          : { backgroundColor: tokens.muted, borderColor: tokens.border },
      ]}
    >
      <Text
        numberOfLines={1}
        style={[
          typography.small,
          { color: hex ? (choiceUsesDarkText(hex) ? "#000000" : "#FFFFFF") : tokens.foreground },
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

/**
 * A `lookup` cell rendered through the field it looks up (`computed.targetField`),
 * so a looked-up select keeps its colored chip, a member its name and a relation
 * its title — not the raw ids the payload carries.
 */
function LookupValue({
  field,
  computed,
  fieldUsers,
  interactive,
}: {
  field: BaseFieldVO;
  computed: LookupComputedVO;
  fieldUsers?: Record<string, UserRefVO>;
  interactive: boolean;
}) {
  const tokens = useTokens();
  const { t, locale } = useI18n();
  if (computed.status === "invalid" || computed.status === "inaccessible") {
    return (
      <Text style={[typography.body, { color: tokens.mutedForeground }]}>
        {t.recordView.lookupUnavailable}
      </Text>
    );
  }
  const values = (Array.isArray(computed.value) ? computed.value : [computed.value]).filter(
    (item) => item !== null && item !== undefined && item !== "",
  );
  if (computed.status === "empty" || computed.status === "unlinked" || values.length === 0) {
    return <Text style={[typography.body, { color: tokens.mutedForeground }]}>—</Text>;
  }
  const rollup = field.options.lookup?.rollup ?? "values";
  const target = computed.targetField;
  if (!target) {
    return (
      <Text style={[typography.body, { color: tokens.foreground }]}>
        {getFieldPreviewText(field, computed.value, undefined, locale) || "-"}
      </Text>
    );
  }
  const displayField = lookupDisplayField(target, rollup);
  return (
    <View style={styles.lookupValues}>
      {values.map((item, index) => (
        <FieldValue
          // Lookup items are positional; they have no identity of their own.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          key={index}
          field={displayField}
          fieldUsers={fieldUsers}
          interactive={interactive}
          value={rollup === "values" ? lookupItemValue(displayField, item) : item}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.full,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  lookupValues: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  link: { textDecorationLine: "underline" },
  expandText: { alignSelf: "flex-start", paddingVertical: 2 },
  highlight: { borderRadius: radius.sm, paddingHorizontal: 4 },
  longText: { gap: 6 },
  dateValue: { gap: 2 },
});
