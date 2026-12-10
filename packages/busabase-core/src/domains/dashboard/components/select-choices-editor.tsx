import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Popover, PopoverContent, PopoverTrigger } from "kui/popover";
import { Check, ChevronDown, ChevronUp, GripVertical, Plus, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { fmt, useCoreI18n } from "../../../i18n";
import { CHOICE_BADGE_CLASS } from "../helpers/field";
import {
  addChoiceDraft,
  type ChoiceDraft,
  moveChoiceDraft,
  removeChoiceDraft,
  renameChoiceDraft,
} from "../helpers/select-choices";

// Match the hue of the choice badges, with enough pigment to distinguish small
// swatches. Dark mode uses deeper tones instead of bright colors on dark surfaces.
const SWATCH: Record<string, string> = {
  slate: "bg-slate-300 dark:bg-slate-600",
  gray: "bg-gray-300 dark:bg-gray-600",
  red: "bg-red-300 dark:bg-red-800",
  rose: "bg-rose-300 dark:bg-rose-800",
  orange: "bg-orange-300 dark:bg-orange-800",
  amber: "bg-amber-300 dark:bg-amber-800",
  yellow: "bg-yellow-300 dark:bg-yellow-800",
  emerald: "bg-emerald-300 dark:bg-emerald-800",
  green: "bg-green-300 dark:bg-green-800",
  teal: "bg-teal-300 dark:bg-teal-800",
  cyan: "bg-cyan-300 dark:bg-cyan-800",
  blue: "bg-blue-300 dark:bg-blue-800",
  indigo: "bg-indigo-300 dark:bg-indigo-800",
  violet: "bg-violet-300 dark:bg-violet-800",
  purple: "bg-purple-300 dark:bg-purple-800",
  pink: "bg-pink-300 dark:bg-pink-800",
};

function SortableChoiceRow({
  id,
  label,
  disabled,
  children,
}: {
  id: string;
  label: string;
  disabled: boolean;
  children: ReactNode;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, disabled });
  return (
    <li
      ref={setNodeRef}
      data-choice-id={id}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`flex items-center gap-1.5 ${isDragging ? "opacity-50" : ""}`}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-label={label}
        disabled={disabled}
        className="-mr-1.5 inline-flex size-7 shrink-0 touch-none cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary active:cursor-grabbing"
      >
        <GripVertical aria-hidden="true" size={16} />
      </button>
      {children}
    </li>
  );
}

/**
 * The choices list for a select / multiselect field, shared by the add-field and
 * edit-field dialogs. Controlled: the dialog owns the drafts and turns them into
 * real choices on submit (`buildSelectChoices`). Each row keeps its choice id, so
 * renaming a choice never detaches the records that already use it.
 */
export function SelectChoicesEditor({
  disabled = false,
  drafts,
  onChange,
  removedNames = [],
}: {
  disabled?: boolean;
  drafts: ChoiceDraft[];
  onChange: (next: ChoiceDraft[]) => void;
  /** Existing choices this edit would drop — shown as a warning, not blocked here. */
  removedNames?: string[];
}) {
  const messages = useCoreI18n();
  // Id of the row that should take focus on the next render (a freshly added one).
  const [colorRow, setColorRow] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const inputRefs = useRef(new Map<string, HTMLInputElement>());
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  useEffect(() => {
    if (!focusId) return;
    inputRefs.current.get(focusId)?.focus();
    setFocusId(null);
  }, [focusId]);

  const addRow = () => {
    const next = addChoiceDraft(drafts);
    onChange(next);
    setFocusId(next[next.length - 1]?.id ?? null);
  };

  return (
    <fieldset className="mt-4 min-w-0" data-testid="select-choices-editor" disabled={disabled}>
      <legend className="text-muted-foreground text-xs">{messages.base.choices}</legend>
      {drafts.length === 0 ? (
        <p className="mt-1 text-muted-foreground text-xs">{messages.base.choicesEmptyHint}</p>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={({ active, over }) => {
            if (!over || active.id === over.id) return;
            const from = drafts.findIndex((item) => item.id === active.id);
            const to = drafts.findIndex((item) => item.id === over.id);
            if (from >= 0 && to >= 0) onChange(arrayMove(drafts, from, to));
          }}
        >
          <SortableContext
            items={drafts.map((item) => item.id)}
            strategy={verticalListSortingStrategy}
          >
            <ul className="mt-1 space-y-1.5">
              {drafts.map((draft, index) => {
                const label = draft.name.trim() || messages.base.choiceNamePlaceholder;
                return (
                  <SortableChoiceRow
                    id={draft.id}
                    key={draft.id}
                    disabled={disabled}
                    label={`${messages.shell.dragToReorder}: ${label}`}
                  >
                    <Popover
                      open={!disabled && colorRow === draft.id}
                      onOpenChange={(open) => setColorRow(open ? draft.id : null)}
                    >
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          aria-label={fmt(messages.base.choiceColor, { name: label })}
                          title={fmt(messages.base.choiceColor, { name: label })}
                          className="flex size-8 shrink-0 items-center justify-center rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                        >
                          <span
                            aria-hidden="true"
                            className={`size-4 rounded-full border-2 border-background ring-1 ring-foreground/40 saturate-50 ${SWATCH[draft.color ?? ""] ?? SWATCH.slate}`}
                          />
                        </button>
                      </PopoverTrigger>
                      <PopoverContent align="start" className="w-64 p-2">
                        <div
                          className="grid grid-cols-4 gap-1"
                          role="group"
                          aria-label={fmt(messages.base.choiceColor, { name: label })}
                        >
                          {(
                            Object.keys(CHOICE_BADGE_CLASS) as Array<
                              keyof typeof messages.base.choiceColorNames
                            >
                          ).map((color) => (
                            <button
                              key={color}
                              type="button"
                              aria-label={messages.base.choiceColorNames[color]}
                              aria-pressed={draft.color === color}
                              disabled={disabled}
                              title={messages.base.choiceColorNames[color]}
                              className={`flex h-9 items-center justify-center rounded border border-black/10 text-white saturate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary dark:border-white/15 ${SWATCH[color]}`}
                              onClick={() => {
                                onChange(
                                  drafts.map((item) =>
                                    item.id === draft.id ? { ...item, color } : item,
                                  ),
                                );
                                setColorRow(null);
                              }}
                            >
                              {draft.color === color && (
                                <span className="flex size-5 items-center justify-center rounded-full bg-black/80 text-white">
                                  <Check aria-hidden="true" size={14} />
                                </span>
                              )}
                            </button>
                          ))}
                        </div>
                      </PopoverContent>
                    </Popover>
                    <input
                      aria-label={messages.base.choiceNamePlaceholder}
                      className="h-8 min-w-0 flex-1 rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary"
                      onChange={(event) =>
                        onChange(renameChoiceDraft(drafts, draft.id, event.target.value))
                      }
                      onKeyDown={(event) => {
                        // Enter on the last row starts the next one, so a list can be
                        // typed straight through. Never let it submit the dialog.
                        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                        event.preventDefault();
                        if (index === drafts.length - 1 && draft.name.trim()) addRow();
                      }}
                      placeholder={messages.base.choiceNamePlaceholder}
                      ref={(element) => {
                        if (element) inputRefs.current.set(draft.id, element);
                        else inputRefs.current.delete(draft.id);
                      }}
                      value={draft.name}
                    />
                    <button
                      aria-label={fmt(messages.base.moveChoiceUp, { name: label })}
                      className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
                      disabled={index === 0}
                      onClick={() => onChange(moveChoiceDraft(drafts, index, -1))}
                      title={fmt(messages.base.moveChoiceUp, { name: label })}
                      type="button"
                    >
                      <ChevronUp size={14} />
                    </button>
                    <button
                      aria-label={fmt(messages.base.moveChoiceDown, { name: label })}
                      className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
                      disabled={index === drafts.length - 1}
                      onClick={() => onChange(moveChoiceDraft(drafts, index, 1))}
                      title={fmt(messages.base.moveChoiceDown, { name: label })}
                      type="button"
                    >
                      <ChevronDown size={14} />
                    </button>
                    <button
                      aria-label={fmt(messages.base.removeChoice, { name: label })}
                      className="rounded p-1 text-muted-foreground transition-colors hover:bg-rejected/10 hover:text-rejected-strong"
                      onClick={() => onChange(removeChoiceDraft(drafts, draft.id))}
                      title={fmt(messages.base.removeChoice, { name: label })}
                      type="button"
                    >
                      <X size={14} />
                    </button>
                  </SortableChoiceRow>
                );
              })}
            </ul>
          </SortableContext>
        </DndContext>
      )}
      <button
        className="mt-2 inline-flex items-center gap-1 rounded-md border border-border/70 border-dashed px-2.5 py-1 text-muted-foreground text-xs transition-colors hover:bg-accent hover:text-foreground"
        onClick={addRow}
        type="button"
      >
        <Plus size={12} />
        {messages.base.addChoice}
      </button>
      {removedNames.length > 0 ? (
        <p className="mt-2 text-amber-700 text-xs dark:text-amber-300" role="status">
          {fmt(messages.base.choicesRemovedHint, { names: removedNames.join(", ") })}
        </p>
      ) : null}
    </fieldset>
  );
}
