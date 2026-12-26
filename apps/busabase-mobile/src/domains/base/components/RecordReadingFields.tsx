import type { RecordLayoutVO, RecordVO } from "busabase-contract/types";
import { recordReadingGroups } from "busabase-core/dashboard/record-reading";
import { Check, ChevronDown, ChevronRight, ChevronUp, PanelsTopLeft } from "lucide-react-native";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { NativeBottomSheet, NativeRow } from "~/components/native-screen";
import { fmt, useI18n } from "~/i18n";
import { mobile, radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { FieldList } from "./FieldList";

/** Without a layout the record shows this many fields before 「显示更多字段」. */
const DEFAULT_VISIBLE_FIELDS = 7;

interface Props {
  record: RecordVO;
  layouts: RecordLayoutVO[];
  layout: RecordLayoutVO | null;
  onSelectLayout: (id: string | null) => void;
}

/**
 * The record's fields read through the Base's chosen layout, as on the web:
 * pinned compact fields first, then titled sections that can start folded,
 * then every field the layout doesn't mention in Base order. Without a layout
 * the list reads as before.
 */
export function RecordReadingFields({ record, layouts, layout, onSelectLayout }: Props) {
  const tokens = useTokens();
  const { t } = useI18n();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [fieldsExpanded, setFieldsExpanded] = useState(false);
  const { pinned, sections } = recordReadingGroups(record.base, layout?.config);
  // Folded state per section, reset whenever another layout is chosen.
  const [open, setOpen] = useState<{ layoutId: string | null; bySection: boolean[] }>({
    layoutId: null,
    bySection: [],
  });
  const layoutId = layout?.id ?? null;
  const sectionOpen =
    open.layoutId === layoutId ? open.bySection : sections.map((section) => !section.collapsed);
  const setSectionOpen = (next: boolean[]) => setOpen({ layoutId, bySection: next });
  const titled = sections.some((section) => section.title);
  const payload = record.headCommit.payload;
  const shared = {
    fields: payload,
    fieldUsers: record.fieldUsers,
    computedFields: record.computedFields,
    limitToDefinitions: true,
  };

  const picker =
    layouts.length > 0 ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t.recordView.layout} · ${layout?.name ?? t.recordView.layoutDefault}`}
        hitSlop={mobile.hitSlop}
        style={({ pressed }) => [styles.picker, { opacity: pressed ? 0.72 : 1 }]}
        onPress={() => setPickerOpen(true)}
      >
        <PanelsTopLeft size={15} color={tokens.mutedForeground} />
        <Text numberOfLines={1} style={[typography.small, { color: tokens.foreground }]}>
          {layout?.name ?? t.recordView.layoutDefault}
        </Text>
        <ChevronDown size={14} color={tokens.mutedForeground} />
      </Pressable>
    ) : null;

  const sheet = (
    <NativeBottomSheet
      visible={pickerOpen}
      title={t.recordView.layout}
      showCloseButton
      maxHeight="80%"
      onClose={() => setPickerOpen(false)}
    >
      <ScrollView nestedScrollEnabled style={[styles.options, { borderColor: tokens.border }]}>
        {[
          { id: null, name: t.recordView.layoutDefault, description: "" },
          ...layouts.map((item) => ({
            id: item.id,
            name: item.name,
            description: item.description,
          })),
        ].map((option, index, all) => {
          const selected = option.id === layoutId;
          return (
            <Pressable
              key={option.id ?? "default"}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              style={({ pressed }) => [
                styles.option,
                index < all.length - 1 ? { borderBottomWidth: StyleSheet.hairlineWidth } : null,
                {
                  backgroundColor: selected ? tokens.primaryMuted : tokens.surface,
                  borderColor: tokens.border,
                  opacity: pressed ? 0.72 : 1,
                },
              ]}
              onPress={() => {
                onSelectLayout(option.id);
                setPickerOpen(false);
              }}
            >
              <View style={styles.optionText}>
                <Text style={[typography.body, { color: tokens.foreground }]}>{option.name}</Text>
                {option.description ? (
                  <Text style={[typography.caption, { color: tokens.mutedForeground }]}>
                    {option.description}
                  </Text>
                ) : null}
              </View>
              {selected ? <Check size={17} color={tokens.foreground} /> : null}
            </Pressable>
          );
        })}
      </ScrollView>
      {titled ? (
        <View style={styles.groupActions}>
          <NativeRow
            title={t.recordView.layoutExpandAll}
            leading={<ChevronDown size={18} color={tokens.mutedForeground} />}
            onPress={() => {
              setSectionOpen(sections.map(() => true));
              setPickerOpen(false);
            }}
          />
          <NativeRow
            title={t.recordView.layoutCollapseAll}
            leading={<ChevronUp size={18} color={tokens.mutedForeground} />}
            last
            onPress={() => {
              setSectionOpen(sections.map((section) => !section.title));
              setPickerOpen(false);
            }}
          />
        </View>
      ) : null}
    </NativeBottomSheet>
  );

  if (!layout) {
    // The built-in default: every field but the title in Base order, the first few shown.
    const all = sections.flatMap((section) => section.fields);
    const visible = fieldsExpanded
      ? all
      : all.filter((field, index) => index < DEFAULT_VISIBLE_FIELDS || field.required);
    const hiddenCount = all.length - visible.length;
    return (
      <>
        {picker}
        <FieldList {...shared} definitions={visible} variant="grouped" />
        {hiddenCount > 0 || fieldsExpanded ? (
          <NativeRow
            title={
              fieldsExpanded
                ? t.recordView.showFewerFields
                : fmt(t.recordView.showMoreFields, { count: hiddenCount })
            }
            leading={
              fieldsExpanded ? (
                <ChevronUp size={18} color={tokens.mutedForeground} />
              ) : (
                <ChevronDown size={18} color={tokens.mutedForeground} />
              )
            }
            last
            onPress={() => setFieldsExpanded((current) => !current)}
          />
        ) : null}
        {sheet}
      </>
    );
  }

  return (
    <>
      {picker}
      {pinned.length > 0 ? (
        <View
          style={[styles.pinned, { backgroundColor: tokens.surface, borderColor: tokens.border }]}
        >
          <FieldList {...shared} definitions={pinned} variant="compact" />
        </View>
      ) : null}
      {sections.map((section, index) => {
        const isOpen = !section.title || sectionOpen[index] !== false;
        return (
          <View key={`${index}:${section.title}`} style={styles.section}>
            {section.title ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: isOpen }}
                style={({ pressed }) => [
                  styles.sectionHeader,
                  { borderColor: tokens.border, opacity: pressed ? 0.72 : 1 },
                ]}
                onPress={() => {
                  const next = sections.map((_, at) => sectionOpen[at] !== false);
                  next[index] = !isOpen;
                  setSectionOpen(next);
                }}
              >
                {isOpen ? (
                  <ChevronDown size={16} color={tokens.mutedForeground} />
                ) : (
                  <ChevronRight size={16} color={tokens.mutedForeground} />
                )}
                <Text
                  style={[typography.bodyEm, styles.sectionTitle, { color: tokens.foreground }]}
                >
                  {section.title}
                </Text>
                <Text style={[typography.caption, { color: tokens.mutedForeground }]}>
                  {fmt(t.recordView.layoutSectionCount, { count: section.fields.length })}
                </Text>
              </Pressable>
            ) : null}
            {isOpen ? (
              <FieldList {...shared} definitions={section.fields} variant="grouped" />
            ) : null}
          </View>
        );
      })}
      {sheet}
    </>
  );
}

const styles = StyleSheet.create({
  picker: {
    alignItems: "center",
    alignSelf: "flex-start",
    flexDirection: "row",
    gap: 6,
    paddingVertical: spacing[1],
  },
  options: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth },
  option: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing[3],
    minHeight: 48,
    paddingHorizontal: spacing[4],
    paddingVertical: spacing[2],
  },
  optionText: { flex: 1, gap: 2 },
  groupActions: { marginTop: spacing[3] },
  pinned: {
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing[3],
  },
  section: { gap: spacing[1] },
  sectionHeader: {
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: spacing[2],
    paddingVertical: spacing[2],
  },
  sectionTitle: { flex: 1 },
});
