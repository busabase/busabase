"use client";

import type { AcpUsage } from "@acp-ui/core/reduce";
import { Button } from "kui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import { cn } from "kui/utils";
import { ChevronDown, Cpu } from "lucide-react";
import { type ComponentType, type ReactNode, useEffect, useId, useState } from "react";
import { formatAcpCost } from "../session-meta/format-cost";
export interface AcpPickerSelect {
  id: string;
  name: string;
  currentValue: string;
  options: readonly { value: string; name: string }[];
  contextWindowTokens?: number | null;
  maxOutputTokens?: number | null;
}
export interface AcpModelPickerOption {
  value: string;
  name: string;
  icon?: ComponentType<{ className?: string }>;
  disabled?: boolean;
  badge?: string;
  detail?: string;
  thinking?: AcpPickerSelect;
  contextWindowTokens?: number | null;
  maxOutputTokens?: number | null;
}
export interface AcpPickerModelSelect extends Omit<AcpPickerSelect, "options"> {
  options: readonly AcpModelPickerOption[];
}
export type AcpModelIconRenderer = (props: {
  value: string;
  name: string;
  className?: string;
}) => ReactNode;
export interface AcpModelPickerLabels {
  model: string;
  reasoning: string;
  context: string;
  notReported: string;
  contextValue: (value: string) => string;
  maxOutput: (value: string) => string;
  contextTitle: (value: string) => string;
  contextWindow: (value: string) => string;
  reportedContext: (value: string) => string;
  contextCapacity: (value: string) => string;
  contextUnreported: string;
  sessionCost: (value: string) => string;
  summary: (model: string, reasoning: string | undefined, context: string) => string;
}
const defaultPickerLabels: AcpModelPickerLabels = {
  model: "Model",
  reasoning: "Reasoning",
  context: "Context",
  notReported: "Not reported",
  contextValue: (value) => `${value} context`,
  maxOutput: (value) => `${value} max output`,
  contextTitle: (value) => `Context: ${value}`,
  contextWindow: (value) => `Context window: ${value}`,
  reportedContext: (value) => `Last reported context: ${value} tokens`,
  contextCapacity: (value) => `Context window: ${value} tokens`,
  contextUnreported: "Context window not reported",
  sessionCost: (value) => `Session cost: ${value}`,
  summary: (model, reasoning, context) =>
    `Current model: ${model}. ${reasoning ? `Reasoning: ${reasoning}. ` : ""}Context window: ${context}.`,
};
export const formatTokenCount = (value?: number | null): string | undefined => {
  if (!value || !Number.isFinite(value) || value <= 0) return undefined;
  if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(2))}M`;
  if (value >= 1_000) return `${Number((value / 1_000).toFixed(1))}K`;
  return String(Math.round(value));
};

/** Context and output limits as one line, for a row's hover hint. */
const describeModelLimits = (
  option: { contextWindowTokens?: number | null; maxOutputTokens?: number | null },
  labels: AcpModelPickerLabels,
): string | undefined => {
  const context = formatTokenCount(option.contextWindowTokens);
  const output = formatTokenCount(option.maxOutputTokens);
  return (
    [context && labels.contextValue(context), output && labels.maxOutput(output)]
      .filter(Boolean)
      .join(" · ") || undefined
  );
};

/** Same dot as kui's radio indicator, so rows with and without levels mark "current" alike. */
function CurrentModelDot() {
  return (
    <span aria-hidden className="absolute left-2 flex size-3.5 items-center justify-center">
      <span className="size-2 rounded-full bg-current" />
    </span>
  );
}

/**
 * One line per model: icon, name and badge on the left; the short detail
 * (Buda passes the credit multiplier) right-aligned so it reads as a column.
 * Limits and reasoning levels stay out of the row: the header describes the
 * current model and the submenu holds the levels.
 */
function ModelOptionLabel({
  option,
  renderIcon,
  reserveChevron,
}: {
  option: AcpModelPickerOption;
  renderIcon?: AcpModelIconRenderer;
  /** Rows without a submenu keep the chevron's width so details line up. */
  reserveChevron?: boolean;
}) {
  const Icon = option.icon;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      {Icon ? (
        <Icon className="size-4 shrink-0 text-foreground" />
      ) : (
        (renderIcon?.({
          value: option.value,
          name: option.name,
          className: "size-4 shrink-0 text-foreground",
        }) ?? <Cpu className="size-4 shrink-0 text-muted-foreground" />)
      )}
      <span className="min-w-0 truncate">{option.name}</span>
      {option.badge && (
        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground">
          {option.badge}
        </span>
      )}
      {option.detail && (
        <span className="ml-auto max-w-24 shrink-0 truncate pl-2 text-xs tabular-nums text-muted-foreground">
          {option.detail}
        </span>
      )}
      {reserveChevron && <span aria-hidden className="size-4 shrink-0" />}
    </span>
  );
}

/** Per-model capabilities come from the agent; hover only reveals those choices. */
export function AcpModelPicker({
  modelOption,
  thinkingOption,
  thinkingLabel,
  disabled,
  error,
  showError = true,
  onChange,
  onThinkingChange,
  renderModelIcon,
  contextUsage,
  showContextInTrigger = true,
  className,
  labels: supplied,
}: {
  modelOption: AcpPickerModelSelect | null;
  thinkingOption?: AcpPickerSelect | null;
  thinkingLabel?: string;
  disabled: boolean;
  error?: string | null;
  /** Keep error-driven menu recovery when the host renders a shared notice. */
  showError?: boolean;
  onChange: (value: string, thinkingValue?: string) => void;
  onThinkingChange?: (value: string) => void;
  renderModelIcon?: AcpModelIconRenderer;
  contextUsage?: AcpUsage | null;
  /** Show context usage or capacity beside the model in the compact trigger. */
  showContextInTrigger?: boolean;
  className?: string;
  labels?: Partial<AcpModelPickerLabels>;
}) {
  const labels = { ...defaultPickerLabels, ...supplied };
  const currentChoice = modelOption?.options.find(
    (option) => option.value === modelOption.currentValue,
  );
  const capacity = currentChoice?.contextWindowTokens ?? modelOption?.contextWindowTokens;
  const currentOutput = formatTokenCount(
    currentChoice?.maxOutputTokens ?? modelOption?.maxOutputTokens,
  );
  const contextLabel =
    contextUsage &&
    Number.isFinite(contextUsage.used) &&
    contextUsage.used >= 0 &&
    contextUsage.size > 0
      ? `${formatTokenCount(contextUsage.used) ?? "0"} / ${formatTokenCount(contextUsage.size)}`
      : formatTokenCount(capacity);
  const Icon = currentChoice?.icon;
  const descriptionId = useId();
  const [open, setOpen] = useState(false);
  const [submenuModel, setSubmenuModel] = useState<string | null>(null);
  const [requestedModel, setRequestedModel] = useState<string | null>(null);
  const hasThinking = Boolean(thinkingOption && onThinkingChange);
  const hasModelSubmenus = Boolean(
    modelOption?.options.some(
      (choice) => choice.thinking || (choice.value === modelOption.currentValue && hasThinking),
    ),
  );
  const label = thinkingOption
    ? (thinkingLabel ?? thinkingOption.name)
    : contextUsage
      ? labels.context
      : labels.model;
  const thinkingName =
    thinkingOption?.options.find((choice) => choice.value === thinkingOption.currentValue)?.name ??
    thinkingOption?.currentValue;
  const modelName =
    modelOption?.options.find((choice) => choice.value === modelOption.currentValue)?.name ??
    modelOption?.currentValue;

  // A model click keeps the menu open while ACP confirms both selectors.
  // Only that response can tell us whether the newly selected model has levels.
  useEffect(() => {
    if (!hasThinking) {
      setSubmenuModel((current) =>
        current === modelOption?.currentValue &&
        !modelOption.options.find((choice) => choice.value === current)?.thinking
          ? null
          : current,
      );
    }
    if (!open || disabled || !requestedModel) return;
    if (modelOption?.currentValue === requestedModel) {
      setRequestedModel(null);
      setSubmenuModel(hasThinking ? requestedModel : null);
      if (!hasThinking) setOpen(false);
    } else if (error) {
      setRequestedModel(null);
      setSubmenuModel(null);
      setOpen(false);
    }
  }, [disabled, error, hasThinking, modelOption, open, requestedModel]);

  const changeOpen = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setRequestedModel(null);
      setSubmenuModel(null);
    }
  };
  const changeThinking = (value: string) => {
    onThinkingChange?.(value);
    changeOpen(false);
  };

  return (
    <div
      className="@container/model-picker flex min-w-0 flex-1 flex-col items-end gap-1"
      data-testid="acp-model-picker"
    >
      <DropdownMenu open={open} onOpenChange={changeOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={modelOption ? labels.model : label}
            aria-describedby={descriptionId}
            aria-busy={Boolean(requestedModel && disabled)}
            disabled={disabled}
            className={cn(
              "h-8 min-w-0 shrink max-w-full gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground",
              className,
            )}
            title={[
              modelName,
              thinkingName,
              showContextInTrigger && contextLabel && labels.contextTitle(contextLabel),
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            {modelOption ? (
              Icon ? (
                <Icon className="size-3.5 shrink-0" />
              ) : (
                (renderModelIcon?.({
                  value: modelOption.currentValue,
                  name: modelName ?? modelOption.name,
                  className: "size-3.5 shrink-0",
                }) ?? <Cpu className="size-3.5 shrink-0" />)
              )
            ) : (
              <Cpu className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="truncate">{modelName || modelOption?.name || label}</span>
            {hasThinking && modelOption ? (
              <span className="hidden shrink-0 text-muted-foreground @[11rem]/model-picker:inline">
                · {thinkingName}
              </span>
            ) : !modelOption && hasThinking ? (
              <span className="truncate text-muted-foreground">: {thinkingName}</span>
            ) : null}
            {showContextInTrigger && contextLabel && (
              <span
                className="hidden shrink-0 text-[11px] tabular-nums text-muted-foreground @[22rem]/model-picker:inline"
                role="img"
                aria-label={labels.contextWindow(contextLabel)}
              >
                {contextLabel}
              </span>
            )}
            <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          side="top"
          // Leave room for the 8rem level menu and both viewport edges even
          // when neither side of a centered model menu could fit it otherwise.
          collisionPadding={hasModelSubmenus ? { left: 8, right: 136 } : 8}
          className={
            hasModelSubmenus
              ? "min-w-[min(15rem,calc(100vw-9rem))] max-w-[min(22rem,calc(100vw-9rem))]"
              : "min-w-60 max-w-[min(22rem,calc(100vw-1rem))]"
          }
        >
          <div className="mb-1 border-b border-border px-2 pt-1 pb-2 text-xs text-muted-foreground">
            <span className="block truncate font-medium text-foreground">
              {modelName || modelOption?.name || labels.model}
            </span>
            <span className="flex flex-wrap gap-x-2">
              {contextUsage && contextLabel ? (
                <span>{labels.reportedContext(contextLabel)}</span>
              ) : capacity ? (
                <span>
                  {labels.contextCapacity(formatTokenCount(capacity) ?? labels.notReported)}
                </span>
              ) : (
                <span>{labels.contextUnreported}</span>
              )}
              {currentOutput && <span>{labels.maxOutput(currentOutput)}</span>}
            </span>
            {contextUsage?.cost && (
              <span className="block">{labels.sessionCost(formatAcpCost(contextUsage.cost))}</span>
            )}
          </div>
          {modelOption ? (
            <DropdownMenuRadioGroup value={modelOption.currentValue}>
              {modelOption.options.map((choice) => {
                const isCurrent = choice.value === modelOption.currentValue;
                const thinking = (isCurrent ? thinkingOption : null) ?? choice.thinking;
                const levelName =
                  thinking?.options.find((level) => level.value === thinking.currentValue)?.name ??
                  thinking?.currentValue;
                const choiceLabel = thinkingLabel ?? thinking?.name;
                // Hover shows what a one-line row may cut: the full name and limits.
                const hint = [choice.name, describeModelLimits(choice, labels)]
                  .filter(Boolean)
                  .join(" · ");
                return thinking && (!isCurrent || onThinkingChange) ? (
                  <DropdownMenuSub
                    key={choice.value}
                    open={submenuModel === choice.value}
                    onOpenChange={(next) =>
                      setSubmenuModel((current) =>
                        next ? choice.value : current === choice.value ? null : current,
                      )
                    }
                  >
                    <DropdownMenuSubTrigger
                      disabled={disabled || choice.disabled}
                      aria-label={`${choice.name}, ${choiceLabel}: ${levelName}`}
                      title={hint}
                      className="relative pl-8"
                      onClick={() => {
                        if (disabled || isCurrent) return;
                        setRequestedModel(choice.value);
                        onChange(choice.value);
                      }}
                    >
                      {isCurrent ? <CurrentModelDot /> : null}
                      <ModelOptionLabel option={choice} renderIcon={renderModelIcon} />
                    </DropdownMenuSubTrigger>
                    <DropdownMenuPortal>
                      <DropdownMenuSubContent
                        aria-label={choiceLabel}
                        collisionPadding={8}
                        className="w-32 min-w-0"
                      >
                        {choiceLabel ? (
                          <DropdownMenuLabel className="py-1 text-xs font-normal text-muted-foreground">
                            {choiceLabel}
                          </DropdownMenuLabel>
                        ) : null}
                        <DropdownMenuRadioGroup
                          value={thinking.currentValue}
                          onValueChange={(value) => {
                            if (isCurrent && thinkingOption && onThinkingChange) {
                              changeThinking(value);
                            } else {
                              onChange(choice.value, value);
                              changeOpen(false);
                            }
                          }}
                        >
                          {thinking.options.map((level) => (
                            <DropdownMenuRadioItem
                              key={level.value}
                              value={level.value}
                              disabled={disabled}
                            >
                              <span className="truncate" title={level.name}>
                                {level.name}
                              </span>
                            </DropdownMenuRadioItem>
                          ))}
                        </DropdownMenuRadioGroup>
                      </DropdownMenuSubContent>
                    </DropdownMenuPortal>
                  </DropdownMenuSub>
                ) : (
                  <DropdownMenuRadioItem
                    key={choice.value}
                    value={choice.value}
                    disabled={disabled || choice.disabled}
                    title={hint}
                    onSelect={(event) => {
                      if (choice.value === modelOption.currentValue) return;
                      // Hover never changes the model. An explicit selection
                      // starts one request and keeps its confirmation menu open.
                      event.preventDefault();
                      setSubmenuModel(null);
                      setRequestedModel(choice.value);
                      onChange(choice.value);
                    }}
                  >
                    <ModelOptionLabel
                      option={choice}
                      renderIcon={renderModelIcon}
                      reserveChevron={hasModelSubmenus}
                    />
                  </DropdownMenuRadioItem>
                );
              })}
            </DropdownMenuRadioGroup>
          ) : thinkingOption && onThinkingChange ? (
            <DropdownMenuRadioGroup
              aria-label={label}
              value={thinkingOption.currentValue}
              onValueChange={changeThinking}
            >
              {thinkingOption.options.map((level) => (
                <DropdownMenuRadioItem key={level.value} value={level.value} disabled={disabled}>
                  {level.name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <span id={descriptionId} className="sr-only">
        {labels.summary(
          modelName ?? labels.notReported,
          thinkingName,
          contextLabel ?? labels.notReported,
        )}
      </span>
      {error && showError ? (
        <p className="max-w-64 whitespace-normal text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
