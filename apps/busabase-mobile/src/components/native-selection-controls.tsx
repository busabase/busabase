import * as Haptics from "expo-haptics";
import { Check, ChevronDown } from "lucide-react-native";
import type { ComponentType, ReactNode } from "react";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { fmt, useI18n } from "~/i18n";
import { radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { NativeBottomSheet } from "./native-bottom-sheet";
import { NativeActionBar } from "./native-screen-states";
import { Button } from "./ui/Button";
import { TextInput } from "./ui/TextInput";

interface NativeChoiceOption {
  id: string;
  name: string;
  /** Tells two choices with the same name apart, or says why it cannot be chosen. */
  hint?: string | null;
  disabled?: boolean;
}

interface NativeChoiceListProps {
  choices: ReadonlyArray<NativeChoiceOption>;
  selected: readonly string[];
  multiple?: boolean;
  onToggle: (id: string) => void;
  /** What the search box says. It is there once the list is too long to look through. */
  searchLabel?: string;
}

/** More than this does not fit on a phone at once. */
const SEARCHABLE_FROM = 8;

/** The choices themselves, for a sheet that asks one thing. */
export function NativeChoiceList({
  choices,
  multiple = false,
  onToggle,
  searchLabel,
  selected,
}: NativeChoiceListProps) {
  const tokens = useTokens();
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLowerCase();
  const shown = wanted
    ? choices.filter(({ hint, name }) => `${name} ${hint ?? ""}`.toLowerCase().includes(wanted))
    : choices;
  return (
    <>
      {searchLabel && choices.length > SEARCHABLE_FROM ? (
        <TextInput
          accessibilityLabel={searchLabel}
          onChangeText={setQuery}
          placeholder={searchLabel}
          value={query}
        />
      ) : null}
      <ScrollView
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        style={[styles.choiceOptions, { borderColor: tokens.border }]}
      >
        {shown.map((choice, index) => {
          const isSelected = selected.includes(choice.id);
          return (
            <Pressable
              key={choice.id}
              accessibilityRole={multiple ? "checkbox" : "radio"}
              accessibilityState={{
                disabled: choice.disabled,
                ...(multiple ? { checked: isSelected } : { selected: isSelected }),
              }}
              disabled={choice.disabled}
              style={({ pressed }) => [
                styles.choiceOption,
                index < shown.length - 1 && {
                  borderBottomWidth: StyleSheet.hairlineWidth,
                  borderColor: tokens.border,
                },
                {
                  backgroundColor: isSelected ? tokens.primaryMuted : tokens.surface,
                  opacity: choice.disabled ? 0.52 : pressed ? 0.72 : 1,
                },
              ]}
              onPress={() => {
                void Haptics.selectionAsync();
                onToggle(choice.id);
              }}
            >
              <View style={styles.choiceValue}>
                <Text numberOfLines={2} style={[typography.body, { color: tokens.foreground }]}>
                  {choice.name}
                </Text>
                {choice.hint ? (
                  <Text
                    numberOfLines={1}
                    style={[typography.small, { color: tokens.mutedForeground }]}
                  >
                    {choice.hint}
                  </Text>
                ) : null}
              </View>
              {isSelected ? <Check size={18} color={tokens.foreground} /> : null}
            </Pressable>
          );
        })}
      </ScrollView>
    </>
  );
}

interface NativeChoicePickerProps {
  label: string;
  required?: boolean;
  choices: ReadonlyArray<NativeChoiceOption>;
  selected: string[];
  multiple?: boolean;
  onToggle: (id: string) => void;
  onClear: () => void;
  searchLabel?: string;
  /** They asked for it just now, so it need not be tapped once more. */
  startsOpen?: boolean;
}

export function NativeChoicePicker({
  label,
  required = false,
  choices,
  selected,
  multiple = false,
  onToggle,
  onClear,
  searchLabel,
  startsOpen = false,
}: NativeChoicePickerProps) {
  const tokens = useTokens();
  const { t } = useI18n();
  const [open, setOpen] = useState(startsOpen);
  const selectedChoices = choices.filter((choice) => selected.includes(choice.id));
  const summary =
    selectedChoices.length === 0
      ? multiple
        ? t.choicePicker.selectMany
        : t.choicePicker.selectOne
      : selectedChoices.length === 1
        ? selectedChoices[0]?.name
        : fmt(t.choicePicker.selected, { count: selectedChoices.length });

  const clear = () => {
    onClear();
    setOpen(false);
  };

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${summary}`}
        accessibilityState={{ disabled: choices.length === 0, expanded: open }}
        disabled={choices.length === 0}
        style={({ pressed }) => [
          styles.choiceTrigger,
          {
            backgroundColor: tokens.muted,
            borderColor: open ? tokens.primary : tokens.border,
            opacity: choices.length === 0 ? 0.52 : pressed ? 0.72 : 1,
          },
        ]}
        onPress={() => setOpen(true)}
      >
        <Text
          numberOfLines={1}
          style={[typography.body, styles.choiceValue, { color: tokens.foreground }]}
        >
          {choices.length === 0 ? t.choicePicker.none : summary}
        </Text>
        <ChevronDown size={18} color={tokens.mutedForeground} />
      </Pressable>

      <NativeBottomSheet
        visible={open}
        title={label}
        showCloseButton
        maxHeight="85%"
        onClose={() => setOpen(false)}
        footer={
          multiple || (!required && selected.length > 0) ? (
            <NativeActionBar>
              {multiple ? (
                <Button label={t.choicePicker.done} fullWidth onPress={() => setOpen(false)} />
              ) : null}
              {!required && selected.length > 0 ? (
                <Button label={t.choicePicker.clear} variant="ghost" fullWidth onPress={clear} />
              ) : null}
            </NativeActionBar>
          ) : undefined
        }
      >
        <NativeChoiceList
          choices={choices}
          multiple={multiple}
          onToggle={(id) => {
            onToggle(id);
            if (!multiple) setOpen(false);
          }}
          searchLabel={searchLabel}
          selected={selected}
        />
      </NativeBottomSheet>
    </>
  );
}

interface NativeChipOption<T extends string | null> {
  value: T;
  label: string;
  meta?: string | number;
}

interface NativeChipListProps<T extends string | null> {
  options: NativeChipOption<T>[];
  value: T;
  selectedValues?: T[];
  onChange: (value: T) => void;
}

export function NativeChipList<T extends string | null>({
  options,
  value,
  selectedValues,
  onChange,
}: NativeChipListProps<T>) {
  const tokens = useTokens();
  const selectedSet = new Set(selectedValues ?? []);

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.chipsScroll}
      contentContainerStyle={styles.chipsContent}
    >
      {options.map((option) => {
        const active = option.value === value || selectedSet.has(option.value);
        return (
          <Pressable
            key={option.value ?? "null"}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            style={[
              styles.chip,
              {
                backgroundColor: active ? tokens.primaryMuted : tokens.card,
                borderColor: active ? tokens.primary : tokens.border,
              },
            ]}
            onPress={() => {
              void Haptics.selectionAsync();
              onChange(option.value);
            }}
          >
            <Text
              style={[
                typography.small,
                { color: active ? tokens.foreground : tokens.mutedForeground },
              ]}
            >
              {option.label}
            </Text>
            {option.meta !== undefined ? (
              <View
                style={[
                  styles.chipBadge,
                  { backgroundColor: active ? tokens.primary : tokens.muted },
                ]}
              >
                <Text
                  style={[
                    typography.caption,
                    { color: active ? tokens.primaryForeground : tokens.mutedForeground },
                  ]}
                >
                  {option.meta}
                </Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

interface NativeSegmentOption<T extends string> {
  value: T;
  label: string;
  meta?: string | number;
  icon?: ReactNode;
  Icon?: ComponentType<{ size?: number; color?: string }>;
}

interface NativeSegmentedControlProps<T extends string> {
  options: NativeSegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
}

export function NativeSegmentedControl<T extends string>({
  options,
  value,
  onChange,
}: NativeSegmentedControlProps<T>) {
  const tokens = useTokens();

  return (
    <View style={[styles.segmented, { backgroundColor: tokens.muted, borderColor: tokens.border }]}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            style={[styles.segment, { backgroundColor: active ? tokens.surface : "transparent" }]}
            onPress={() => {
              if (!active) {
                void Haptics.selectionAsync();
              }
              onChange(option.value);
            }}
          >
            {option.Icon ? (
              <option.Icon size={15} color={active ? tokens.foreground : tokens.mutedForeground} />
            ) : (
              option.icon
            )}
            <Text
              style={[
                typography.small,
                { color: active ? tokens.foreground : tokens.mutedForeground },
              ]}
            >
              {option.label}
            </Text>
            {option.meta !== undefined ? (
              <View
                style={[
                  styles.segmentBadge,
                  { backgroundColor: active ? tokens.primary : tokens.surface },
                ]}
              >
                <Text
                  style={[
                    typography.caption,
                    { color: active ? tokens.primaryForeground : tokens.mutedForeground },
                  ]}
                >
                  {option.meta}
                </Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  choiceTrigger: {
    minHeight: 44,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  choiceValue: { flex: 1, minWidth: 0 },
  choiceOptions: {
    maxHeight: 360,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    overflow: "hidden",
  },
  choiceOption: {
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  chipsScroll: { flexGrow: 0 },
  chipsContent: { paddingHorizontal: spacing[5], gap: 8 },
  chip: {
    minHeight: 30,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.full,
    paddingHorizontal: 10,
  },
  chipBadge: {
    minWidth: 20,
    height: 20,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  segmented: {
    marginHorizontal: spacing[5],
    minHeight: 34,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    padding: 3,
    flexDirection: "row",
    gap: 3,
  },
  segment: {
    flex: 1,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 6,
  },
  segmentBadge: {
    minWidth: 19,
    height: 19,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
  },
});
