"use client";

import { Checkbox } from "kui/checkbox";
import { RadioGroupItem } from "kui/radio-group";
import { cn } from "kui/utils";

/** One answer as a row you can click anywhere on. */
export const chatOptionClass = (checked: boolean): string =>
  cn(
    "flex min-h-10 cursor-pointer select-none items-center gap-2.5 rounded-md border px-3 py-2 transition-all duration-200 has-disabled:cursor-not-allowed has-disabled:opacity-60",
    checked
      ? "border-primary bg-primary/5 dark:bg-primary/10"
      : "border-border/50 bg-card hover:border-accent-foreground/10 hover:bg-accent/50",
  );

/**
 * An answer to the agent's question: its control, label and optional hint.
 * With `multiple` it is a checkbox; otherwise a radio, which must sit inside a
 * kui `RadioGroup`.
 */
export function ChatOptionItem({
  id,
  value,
  label,
  description,
  multiple = false,
  checked,
  disabled = false,
  onToggle,
  onClear,
}: {
  id: string;
  value: string;
  label: string;
  description?: string;
  multiple?: boolean;
  checked: boolean;
  disabled?: boolean;
  /** Checkbox only; a radio reports through its group. */
  onToggle?: () => void;
  /** Radio only: clicking the chosen answer again takes it back. */
  onClear?: () => void;
}) {
  return (
    <label htmlFor={id} className={chatOptionClass(checked)}>
      {multiple ? (
        <Checkbox
          id={id}
          checked={checked}
          disabled={disabled}
          onCheckedChange={() => onToggle?.()}
          className="rounded-[3px]"
        />
      ) : (
        <RadioGroupItem
          id={id}
          value={value}
          disabled={disabled}
          onClick={checked ? onClear : undefined}
        />
      )}
      <div className="flex min-w-0 flex-col gap-0.5 font-normal">
        <span className="break-words font-medium text-foreground text-sm">{label}</span>
        {description ? <span className="text-muted-foreground text-xs">{description}</span> : null}
      </div>
    </label>
  );
}
