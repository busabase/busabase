"use client";

import type { BaseFieldVO } from "busabase-contract/types";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "kui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "kui/popover";
import { Check, ChevronDown, Search, X } from "lucide-react";
import {
  type ReactElement,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { fmt, useCoreLocale } from "../../../i18n";
import { choiceFieldMessages } from "../../../i18n/choice-field";
import {
  getChoiceBadgeClass,
  getChoiceRawValues,
  getChoiceStyle,
  type ResolvedChoice,
  resolveChoiceValue,
} from "../helpers/field";

type Choice = NonNullable<BaseFieldVO["options"]["choices"]>[number];

/** Curated metadata is enough for a picker, including on public Forms. */
interface ChoiceFieldDefinition {
  slug: string;
  type: BaseFieldVO["type"];
  required?: boolean;
  options: Pick<BaseFieldVO["options"], "choices">;
}

/**
 * Popover sizing for an option picker anchored to its trigger: as wide as the
 * trigger up to 480px, never narrower than 280px. Used by the record form's
 * picker and by the grid cell's picker, so both open the same panel.
 */
export const choicePopoverClassName =
  "flex max-h-[var(--radix-popover-content-available-height)] w-[min(480px,var(--radix-popover-trigger-width))] min-w-[min(280px,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] flex-col overflow-hidden p-0";

interface ChoiceOptionsPanelProps {
  field: ChoiceFieldDefinition;
  fieldName: string;
  /** Direct edits can enforce required selections while a form allows incomplete drafts. */
  allowEmpty?: boolean;
  /** Text already typed into the search box (type-to-edit in the grid). */
  initialQuery?: string;
  inputId: string;
  onChange: (value: unknown, reason: "choose" | "clear") => void;
  onDone?: () => void;
  /** The search box, for the host's popover/dialog to focus when it opens. */
  searchInputRef?: RefObject<HTMLInputElement | null>;
  value: unknown;
}

/**
 * The searchable option list of a select / multiselect field: search box,
 * listbox, empty state and the "N selected · Clear" footer, with the keyboard
 * model (arrows, Home/End, Enter, Space on the list, IME-safe). Mount it only
 * while its popover is open: each mount starts a fresh search on the current
 * selection.
 *
 * Shared by the record form (`ChoiceFieldEditor`, in its popover or phone
 * sheet) and the grid's in-cell editor, so an option is picked the same way in
 * both. It never decides what a pick means: `onChange` reports the next value
 * and why (an option was chosen, or the selection was cleared), and the host
 * decides whether that closes, saves, or only updates a draft.
 */
export function ChoiceOptionsPanel({
  field,
  fieldName,
  allowEmpty = !field.required || field.type === "multiselect",
  initialQuery = "",
  inputId,
  onChange,
  onDone,
  searchInputRef,
  value,
}: ChoiceOptionsPanelProps) {
  const copy = choiceFieldMessages[useCoreLocale()];
  const multiple = field.type === "multiselect";
  const choices = field.options.choices ?? [];
  const rawValues = getChoiceRawValues(value);
  const selected = rawValues.map((raw) => resolveChoiceValue(raw, choices));
  const selectedIds = new Set(selected.flatMap((item) => (item.choice ? [item.choice.id] : [])));
  const [query, setQuery] = useState(initialQuery);
  const search = query.trim().toLocaleLowerCase();
  const candidates = choices.filter((choice) => choice.name.toLocaleLowerCase().includes(search));
  // Open on the first selected option the opening search still shows.
  const [activeIndex, setActiveIndex] = useState(() =>
    Math.max(
      0,
      candidates.findIndex((choice) => selectedIds.has(choice.id)),
    ),
  );
  const ownInputRef = useRef<HTMLInputElement>(null);
  const inputRef = searchInputRef ?? ownInputRef;
  const listRef = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const activeChoice = candidates[Math.min(activeIndex, candidates.length - 1)];
  const activeId = activeChoice ? `${inputId}-choice-${activeChoice.id}` : undefined;
  const listId = `${inputId}-choices`;

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  const choose = (choice: Choice) => {
    if (!multiple) {
      onChange(choice.id, "choose");
      return;
    }
    const next = selectedIds.has(choice.id)
      ? selected.filter((item) => item.choice?.id !== choice.id)
      : [...selected, { raw: choice.id, choice }];
    if (!allowEmpty && next.length === 0) return;
    onChange([...new Set(next.map((item) => item.choice?.id ?? item.raw))], "choose");
  };
  const navigate = (event: ReactKeyboardEvent<HTMLElement>, fromSearch: boolean) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current) {
      if (event.key === "Enter") event.preventDefault();
      return;
    }
    if (event.key === "Enter" || (!fromSearch && event.key === " ")) {
      event.preventDefault();
      if (activeChoice) choose(activeChoice);
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      // Home/End retain their normal text-editing meaning in the search box.
      if (fromSearch && (event.key === "Home" || event.key === "End")) return;
      event.preventDefault();
      if (fromSearch && multiple) {
        listRef.current?.focus();
        return;
      }
      setActiveIndex((index) =>
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? Math.max(0, candidates.length - 1)
            : Math.max(
                0,
                Math.min(candidates.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)),
              ),
      );
    }
  };
  const clear = () => {
    onChange(multiple ? [] : "", "clear");
    inputRef.current?.focus();
  };

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b px-3">
        <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <input
          {...(!multiple
            ? ({
                role: "combobox",
                "aria-expanded": true,
                "aria-autocomplete": "list",
                "aria-activedescendant": activeId,
              } as const)
            : {})}
          aria-controls={listId}
          aria-label={`${copy.search} — ${fieldName}`}
          className="h-11 w-full min-w-0 bg-transparent text-base outline-none sm:text-sm"
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onKeyDown={(event) => navigate(event, true)}
          placeholder={copy.search}
          ref={inputRef}
          type="text"
          value={query}
        />
        {query ? (
          <button
            aria-label={copy.clearSearch}
            className="grid min-h-9 min-w-9 place-items-center rounded hover:bg-accent max-sm:min-h-11 max-sm:min-w-11"
            onClick={() => {
              setQuery("");
              setActiveIndex(0);
              inputRef.current?.focus();
            }}
            type="button"
          >
            <X aria-hidden className="size-4" />
          </button>
        ) : null}
      </div>
      <div
        aria-activedescendant={multiple ? activeId : undefined}
        aria-label={fieldName}
        aria-multiselectable={multiple || undefined}
        className="min-h-0 max-h-80 overflow-y-auto overscroll-contain p-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
        id={listId}
        onKeyDown={(event) => navigate(event, false)}
        ref={listRef}
        role="listbox"
        tabIndex={multiple ? 0 : -1}
      >
        {candidates.map((choice, index) => {
          const checked = selectedIds.has(choice.id);
          const duplicateName = choices.some(
            (other) => other.id !== choice.id && other.name === choice.name,
          );
          return (
            <div
              aria-label={duplicateName ? `${choice.name} — ${choice.id}` : choice.name}
              aria-selected={checked}
              aria-disabled={
                (multiple &&
                  !allowEmpty &&
                  checked &&
                  selected.every((item) => item.choice?.id === choice.id)) ||
                undefined
              }
              className={`flex min-h-9 cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm max-sm:min-h-11 ${activeChoice?.id === choice.id ? "bg-accent" : "hover:bg-accent/60"}`}
              data-option-id={choice.id}
              id={`${inputId}-choice-${choice.id}`}
              key={choice.id}
              onClick={() => choose(choice)}
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => setActiveIndex(index)}
              role="option"
              tabIndex={-1}
              title={choice.name}
            >
              <span
                aria-hidden
                className={`grid size-4 shrink-0 place-items-center border ${multiple ? "rounded" : "rounded-full"} ${checked ? "border-primary text-primary" : "border-muted-foreground/50"}`}
              >
                {checked ? (
                  multiple ? (
                    <Check className="size-3.5" />
                  ) : (
                    <span className="size-2 rounded-full bg-current" />
                  )
                ) : null}
              </span>
              <span
                style={getChoiceStyle(choice.color)}
                className={`min-w-0 truncate rounded-full border px-2 py-0.5 text-xs ${getChoiceBadgeClass(choice.color)}`}
              >
                {choice.name}
              </span>
              {duplicateName ? (
                <span className="ml-auto truncate font-mono text-muted-foreground text-xs">
                  {choice.id}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
      {candidates.length === 0 ? (
        <p className="px-3 py-5 text-center text-muted-foreground text-sm" role="status">
          {choices.length === 0 ? copy.noOptions : copy.noMatches}
        </p>
      ) : null}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t px-3 py-2 text-muted-foreground text-xs">
        <span aria-live="polite" className="mr-auto">
          {fmt(copy.selected, { count: rawValues.length })}
        </span>
        {rawValues.length > 0 && allowEmpty ? (
          <button
            className="min-h-8 rounded px-2 hover:bg-accent hover:text-foreground max-sm:min-h-11"
            onClick={clear}
            type="button"
          >
            {copy.clearSelection}
          </button>
        ) : null}
        {onDone ? (
          <button
            className="min-h-8 shrink-0 rounded bg-primary px-3 font-medium text-primary-foreground hover:bg-primary/90"
            onClick={onDone}
            type="button"
          >
            {copy.done}
          </button>
        ) : null}
      </div>
    </>
  );
}

/** The same desktop popover and mobile sheet for form drafts and direct edits. */
export function ChoicePicker({
  fieldName,
  trigger,
  open,
  onOpenChange,
  onCancel,
  showDesktopDone,
  children,
  ...panel
}: Omit<ChoiceOptionsPanelProps, "searchInputRef" | "onDone"> & {
  trigger: ReactElement;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCancel?: () => void;
  showDesktopDone?: boolean;
  children?: ReactNode;
}) {
  const copy = choiceFieldMessages[useCoreLocale()];
  const inputRef = useRef<HTMLInputElement>(null);
  const [mobile, setMobile] = useState(false);
  const [viewportHeight, setViewportHeight] = useState<number>();
  const [viewportBottom, setViewportBottom] = useState(0);

  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 639px)");
    const update = () => {
      setMobile(media?.matches ?? false);
      setViewportHeight(window.visualViewport?.height ?? window.innerHeight);
      setViewportBottom(
        Math.max(
          0,
          window.innerHeight -
            (window.visualViewport?.height ?? window.innerHeight) -
            (window.visualViewport?.offsetTop ?? 0),
        ),
      );
    };
    update();
    media?.addEventListener("change", update);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    return () => {
      media?.removeEventListener("change", update);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
    };
  }, []);

  const focusSearch = (event: Event) => {
    event.preventDefault();
    inputRef.current?.focus();
  };
  const handleEscape = (event: KeyboardEvent) => {
    if (!onCancel) return;
    event.preventDefault();
    onCancel();
  };
  const content = (
    <>
      {mobile ? (
        <div className="flex shrink-0 items-center justify-between border-b px-4 py-3">
          <DialogTitle className="text-sm">{fieldName}</DialogTitle>
          <button
            className="min-h-11 rounded px-3 text-primary text-sm"
            onClick={() => onOpenChange(false)}
            type="button"
          >
            {copy.done}
          </button>
        </div>
      ) : null}
      {children}
      <ChoiceOptionsPanel
        {...panel}
        fieldName={fieldName}
        onDone={showDesktopDone && !mobile ? () => onOpenChange(false) : undefined}
        searchInputRef={inputRef}
      />
    </>
  );

  return mobile ? (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className="flex flex-col gap-0 overflow-hidden rounded-t-xl p-0"
        onOpenAutoFocus={focusSearch}
        onEscapeKeyDown={handleEscape}
        showCloseButton={false}
        style={{
          bottom: viewportBottom,
          left: 0,
          top: "auto",
          transform: "none",
          translate: "none",
          maxWidth: "none",
          maxHeight: viewportHeight ? Math.min(viewportHeight * 0.85, 560) : "85dvh",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        {content}
      </DialogContent>
    </Dialog>
  ) : (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={fieldName}
        className={choicePopoverClassName}
        collisionPadding={16}
        onOpenAutoFocus={focusSearch}
        onEscapeKeyDown={handleEscape}
      >
        {content}
      </PopoverContent>
    </Popover>
  );
}

/** Controlled record draft editor: closing/searching never writes or clears a record. */
export function ChoiceFieldEditor({
  ariaDescribedBy,
  dataAttributes,
  field,
  fieldName,
  inputId,
  onChange,
  value,
}: {
  ariaDescribedBy?: string;
  dataAttributes?: Record<`data-${string}`, string>;
  field: ChoiceFieldDefinition;
  fieldName: string;
  inputId: string;
  onChange: (value: unknown) => void;
  value: unknown;
}) {
  const copy = choiceFieldMessages[useCoreLocale()];
  const multiple = field.type === "multiselect";
  const choices = field.options.choices ?? [];
  const rawValues = getChoiceRawValues(value);
  const selected = rawValues.map((raw) => resolveChoiceValue(raw, choices));
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [collapse, setCollapse] = useState({ count: rawValues.length, height: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);

  // Measure the actual wrapping, rather than hiding an arbitrary number of tags.
  // biome-ignore lint/correctness/useExhaustiveDependencies: value and options change the measured DOM children.
  useLayoutEffect(() => {
    const chips = chipsRef.current;
    if (!chips || !multiple) return;
    const measure = () => {
      const items = Array.from(chips.children) as HTMLElement[];
      const rows = [...new Set(items.map((item) => item.offsetTop))].sort((a, b) => a - b);
      const secondRow = rows[1] ?? rows[0] ?? 0;
      const visible = items.filter((item) => item.offsetTop <= secondRow);
      setCollapse({
        count: visible.length,
        height: Math.max(
          0,
          ...visible.map((item) => item.offsetTop - (rows[0] ?? 0) + item.offsetHeight),
        ),
      });
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(chips);
    return () => observer?.disconnect();
  }, [multiple, value, field.options.choices]);

  const remove = (index: number) => {
    onChange(multiple ? rawValues.filter((_, itemIndex) => itemIndex !== index) : "");
    triggerRef.current?.focus();
  };
  const badge = (item: ResolvedChoice) => (
    <span
      style={getChoiceStyle(item.issue ? undefined : item.choice?.color)}
      className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${item.issue ? "border-destructive/50 bg-destructive/5 text-destructive" : getChoiceBadgeClass(item.choice?.color)}`}
    >
      <span className="truncate">{item.choice?.name ?? item.raw}</span>
      {item.issue ? <span className="shrink-0">({copy[item.issue]})</span> : null}
    </span>
  );
  const placeholder = multiple ? copy.selectMultiple : copy.select;
  const trigger = (
    <button
      {...dataAttributes}
      aria-describedby={[ariaDescribedBy, `${inputId}-selection`].filter(Boolean).join(" ")}
      aria-label={fieldName}
      className="absolute inset-0 flex w-full items-center justify-end rounded-md pr-2.5 text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary"
      id={inputId}
      ref={triggerRef}
      type="button"
    >
      <ChevronDown aria-hidden className="size-4" />
    </button>
  );
  return (
    <div className="min-w-0" data-choice-field-editor={field.slug}>
      <span className="sr-only" id={`${inputId}-selection`}>
        {selected.length > 0
          ? `${fmt(copy.selected, { count: selected.length })}: ${selected.map((item) => `${item.choice?.name ?? item.raw}${item.issue ? ` (${copy[item.issue]})` : ""}`).join(", ")}`
          : placeholder}
      </span>
      <div className="relative min-h-9 rounded-md border border-border/70 bg-card p-1.5 pr-9">
        {multiple && selected.length > 0 ? (
          <div
            className="pointer-events-none relative z-10 flex flex-wrap items-center gap-1.5 overflow-hidden"
            ref={chipsRef}
            style={!expanded && collapse.height > 0 ? { maxHeight: collapse.height } : undefined}
          >
            {selected.map((item, index) => {
              const hidden = !expanded && index >= collapse.count;
              const label = item.choice?.name ?? item.raw;
              return (
                <span
                  aria-hidden={hidden || undefined}
                  className="inline-flex h-7 min-w-0 max-w-full items-center gap-1 max-sm:h-11"
                  data-choice-id={item.choice?.id ?? item.raw}
                  key={`${item.raw}-${index}`}
                  title={label}
                >
                  {badge(item)}
                  <button
                    aria-label={fmt(copy.remove, { name: label })}
                    className="pointer-events-auto grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent focus-visible:outline-primary max-sm:size-11"
                    onClick={() => remove(index)}
                    tabIndex={hidden ? -1 : undefined}
                    type="button"
                  >
                    <X aria-hidden className="size-3.5" />
                  </button>
                </span>
              );
            })}
          </div>
        ) : (
          <div className="pointer-events-none relative z-10 flex min-h-5 min-w-0 items-center text-sm">
            {selected[0] ? (
              <span className="inline-flex min-w-0 items-center gap-1">
                {badge(selected[0])}
                {!field.required ? (
                  <button
                    aria-label={fmt(copy.remove, {
                      name: selected[0].choice?.name ?? selected[0].raw,
                    })}
                    className="pointer-events-auto grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent focus-visible:outline-primary max-sm:size-11"
                    onClick={() => remove(0)}
                    type="button"
                  >
                    <X aria-hidden className="size-3.5" />
                  </button>
                ) : null}
              </span>
            ) : (
              <span className="truncate text-muted-foreground">{placeholder}</span>
            )}
          </div>
        )}
        <ChoicePicker
          trigger={trigger}
          open={open}
          onOpenChange={setOpen}
          field={field}
          fieldName={fieldName}
          inputId={inputId}
          onChange={(next, reason) => {
            onChange(next);
            // A single choice is made: close, as a native select does.
            if (!multiple && reason === "choose") setOpen(false);
          }}
          value={value}
        />
      </div>
      {multiple && collapse.count < selected.length ? (
        <button
          aria-expanded={expanded}
          className="mt-1 rounded px-1 py-1 text-muted-foreground text-xs hover:text-foreground"
          onClick={() => setExpanded(!expanded)}
          type="button"
        >
          {expanded ? copy.less : fmt(copy.more, { count: selected.length - collapse.count })}
        </button>
      ) : null}
    </div>
  );
}
