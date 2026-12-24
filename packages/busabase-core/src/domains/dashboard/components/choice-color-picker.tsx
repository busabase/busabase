import { Button } from "kui/button";
import { Input } from "kui/input";
import { Popover, PopoverContent, PopoverTrigger } from "kui/popover";
import { Check } from "lucide-react";
import { useId, useState } from "react";
import { HexColorPicker } from "react-colorful";
import { fmt, useCoreI18n } from "../../../i18n";
import {
  CHOICE_PRESETS,
  getChoicePreset,
  normalizeChoiceHex,
} from "../../base/utils/choice-colors";
import { getChoiceSwatchProps } from "../helpers/field";
import { FieldBadge } from "./field-preview";

interface ChoiceColorPickerProps {
  color?: string;
  label: string;
  disabled: boolean;
  onApply: (hex: string) => void;
}

export function ChoiceColorPicker({ color, label, disabled, onApply }: ChoiceColorPickerProps) {
  const messages = useCoreI18n();
  const title = fmt(messages.base.choiceColor, { name: label });
  const swatch = getChoiceSwatchProps(color);
  const inputId = useId();
  const errorId = `${inputId}-error`;
  const [open, setOpen] = useState(false);
  // Keep the last valid preview while the user types. A named color is only
  // replaced with HEX after the user explicitly selects and applies a color.
  const [draft, setDraft] = useState<{ text: string; preview?: string } | null>(null);
  const preview = draft ? draft.preview : color;
  const hex = getChoicePreset(preview);
  const selected = normalizeChoiceHex(preview);
  const next = normalizeChoiceHex(draft?.text.trim());
  const invalid = draft !== null && !next;
  const names = messages.base.choiceColorNames;
  const currentName =
    hex && preview && Object.hasOwn(names, preview) ? names[preview as keyof typeof names] : null;

  const change = (text: string) => {
    setDraft({ text, preview: normalizeChoiceHex(text.trim()) ?? preview });
  };
  const apply = () => {
    if (!next || disabled) return;
    onApply(next);
    setOpen(false);
  };

  return (
    <Popover
      open={open && !disabled}
      onOpenChange={(isOpen) => {
        if (isOpen) setDraft(null);
        setOpen(isOpen);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={title}
          title={title}
          disabled={disabled}
          className="flex size-8 shrink-0 items-center justify-center rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          <span
            aria-hidden="true"
            className={`size-4 rounded-full border-2 border-background ring-1 ring-foreground/40 ${swatch.className}`}
            style={swatch.style}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={title}
        align="start"
        collisionPadding={8}
        className="max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) space-y-3 overflow-y-auto p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="shrink-0 text-muted-foreground text-xs">
            {currentName ?? messages.recordView.preview}
          </span>
          <FieldBadge chip={{ label, color: preview }} />
        </div>
        <div
          className="grid grid-cols-5 gap-1.5"
          role="group"
          aria-label={messages.base.choicePresets}
        >
          {CHOICE_PRESETS.map((preset) => (
            <button
              key={preset.color}
              type="button"
              aria-label={names[preset.name]}
              aria-pressed={selected === preset.color}
              title={`${names[preset.name]} ${preset.color}`}
              className="flex h-8 items-center justify-center rounded border border-foreground/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
              style={{ backgroundColor: preset.color }}
              onClick={() => change(preset.color)}
            >
              {selected === preset.color && (
                <span className="flex size-5 items-center justify-center rounded-full bg-foreground text-background">
                  <Check aria-hidden="true" size={14} />
                </span>
              )}
            </button>
          ))}
        </div>
        <HexColorPicker
          className="h-36! w-full!"
          color={hex ?? CHOICE_PRESETS[0].color}
          onChange={(value) => change(value.toUpperCase())}
        />
        <label htmlFor={inputId} className="flex items-center gap-3 text-muted-foreground text-xs">
          HEX
          <Input
            id={inputId}
            aria-invalid={invalid}
            aria-describedby={invalid ? errorId : undefined}
            className="h-8 font-mono text-foreground"
            autoComplete="off"
            spellCheck={false}
            placeholder="#RRGGBB"
            value={draft?.text ?? hex ?? ""}
            onChange={(event) => change(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              apply();
            }}
          />
        </label>
        {invalid && (
          <p className="text-destructive text-xs" id={errorId} role="alert">
            {messages.base.choiceInvalidHex}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
            {messages.common.cancel}
          </Button>
          <Button type="button" size="sm" disabled={!next || disabled} onClick={apply}>
            {messages.base.choiceApplyColor}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
