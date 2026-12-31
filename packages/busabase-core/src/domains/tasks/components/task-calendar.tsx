"use client";

import {
  type CollisionDetection,
  DndContext,
  DragOverlay,
  type KeyboardCoordinateGetter,
  KeyboardSensor,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import type { UserRefVO } from "busabase-contract/types";
import { Dialog, DialogTitle } from "kui/dialog";
import { AlarmClock, ChevronLeft, ChevronRight, GripVertical } from "lucide-react";
import { type ReactNode, useState } from "react";
import { fmt, useCoreI18n } from "../../../i18n";
import { UserAvatar } from "../../dashboard/components/identity";
import { DialogContent } from "../../dashboard/components/localized-dialog-content";
import { localTimeZone } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import {
  type Bar,
  type DayRange,
  type DragPart,
  dropRange,
  isOn,
  layOutWeek,
  rangeOf,
  toTaskDays,
  WEEKS_SHOWN,
} from "../utils/calendar-layout";
import { addDays, type DaysChange, daysChange, type TaskDays } from "../utils/task-days";
import { describeDays, localDay } from "../utils/task-view";
import { TaskLink, TaskProblem } from "./task-parts";

export interface CalendarEntry extends TaskDays {
  id: string;
  title: string;
  overdue: boolean;
  /** Its page, for what has one. */
  href?: string;
  canMove: boolean;
  tone: "yours" | "others" | "nobody";
  /** Whose it is, where the calendar shows more than the reader's own. */
  person?: UserRefVO | null;
  /** The reader's alone, among tasks that others see as well. */
  isPersonal?: boolean;
}

type DatedEntry = CalendarEntry & { range: DayRange };

/** What is being dragged. Without a range it had no day until now. */
interface Held {
  entry: CalendarEntry;
  part: DragPart;
  from: string;
  range: DayRange | null;
}

/** Lines a week shows before its days say "+N". */
const MOST_LANES = 4;

const TONES: Record<CalendarEntry["tone"], string> = {
  yours: "bg-primary/15 text-foreground max-sm:bg-primary/70",
  // On a phone there is only the colour to go by.
  others: "bg-muted text-foreground max-sm:bg-muted-foreground/35",
  nobody: "border border-border border-dashed bg-card text-foreground",
};
const OVERDUE = "bg-rejected/17 text-rejected-strong dark:text-rejected-soft";

const ARROWS: Record<string, number> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -7,
  ArrowDown: 7,
};

/** With the keyboard it goes from day to day by its first one, however many it takes. */
const keyboardCoordinates: KeyboardCoordinateGetter = (event, { context }) => {
  const step = ARROWS[event.code];
  const bar = context.collisionRect;
  if (!step || !bar) return undefined;
  event.preventDefault();
  const held = context.active?.data.current as Held | undefined;
  const day = context.over ? addDays(String(context.over.id), step) : held?.from;
  const cell = day && context.droppableRects.get(day);
  return cell ? { x: cell.left, y: cell.top + (cell.height - bar.height) / 2 } : undefined;
};

const dayUnder: CollisionDetection = (args) => {
  if (args.pointerCoordinates) return pointerWithin(args);
  const { height, left, top } = args.collisionRect;
  const y = top + height / 2;
  for (const [id, cell] of args.droppableRects) {
    const x = left + cell.width / 2;
    if (x >= cell.left && x < cell.right && y >= cell.top && y < cell.bottom) return [{ id }];
  }
  return [];
};

/** The day under the hand as it takes hold: something long is held anywhere. */
const dayAtStart = (event: Event): string | undefined => {
  const point = "touches" in event ? (event as TouchEvent).touches[0] : (event as MouseEvent);
  if (typeof point?.clientX !== "number") return undefined;
  return document
    .elementsFromPoint?.(point.clientX, point.clientY)
    .map((element) => element.getAttribute("data-task-day"))
    .find((day) => day !== null) as string | undefined;
};

interface Props {
  /** With or without a day: the ones without wait beside the weeks. */
  entries: readonly CalendarEntry[];
  isReading: boolean;
  weeks: readonly (readonly string[])[];
  /** Begins with the week of this day; null for this week. */
  onTurn: (day: string | null) => void;
  /** Resolves once the new days are on screen. */
  onMove: (id: string, change: DaysChange) => Promise<unknown>;
  onOpen: (id: string) => void;
  /** Something is open over it: the list of one day waits until that is closed. */
  isCovered: boolean;
  /** The same ones as rows, for the list of one day. */
  renderRows: (ids: ReadonlySet<string>) => ReactNode;
  /** Beside the name of the months. */
  children?: ReactNode;
}

/** Some weeks of tasks. Something that takes several days is one bar over all of them. */
export function TaskCalendar({
  children,
  entries,
  isCovered,
  isReading,
  onMove,
  onOpen,
  onTurn,
  renderRows,
  weeks,
}: Props) {
  const messages = useCoreI18n();
  const { copy, locale, whyFailed } = useTaskCopy();
  const today = localDay(new Date());
  const [held, setHeld] = useState<Held | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [openDay, setOpenDay] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Shown where they were dropped while the server is still being told. */
  const [moving, setMoving] = useState<Readonly<Record<string, TaskDays>>>({});
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: keyboardCoordinates }),
  );

  const shown = entries.map((entry): CalendarEntry => {
    const days = moving[entry.id];
    return days ? { ...entry, ...days, overdue: false, canMove: false } : entry;
  });
  const dated = shown.flatMap((entry): DatedEntry[] => {
    const range = rangeOf(entry);
    return range ? [{ ...entry, range }] : [];
  });
  const undated = shown.filter(({ dueDate }) => !dueDate);
  const [firstDay, lastDay] = [weeks[0]?.[0] ?? today, weeks.at(-1)?.at(-1) ?? today];
  /** Where the keyboard starts with something that has no day: it has to be on screen. */
  const fromDay = firstDay <= today && today <= lastDay ? today : firstDay;
  const wanted = held && over ? dropRange(held, over, today) : null;

  const move = async ({ entry }: Held, range: DayRange) => {
    const days = toTaskDays(range);
    if (days.dueDate === entry.dueDate && days.startDate === entry.startDate) return;
    setProblem(null);
    setMoving((others) => ({ ...others, [entry.id]: days }));
    try {
      await onMove(entry.id, daysChange(entry, days, localTimeZone()));
    } catch (error) {
      setProblem(whyFailed(error));
    } finally {
      setMoving(({ [entry.id]: _done, ...others }) => others);
    }
  };
  const letGo = () => {
    setHeld(null);
    setOver(null);
  };

  const turn = (by: number) => onTurn(addDays(firstDay, by * WEEKS_SHOWN * 7));
  const nameDay = (day: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(
      new Date(`${day}T00:00:00Z`),
    );
  const turnClassName =
    "inline-flex size-8 items-center justify-center rounded-md border border-border/70 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
  const onOpenDay = openDay ? dated.filter(({ range }) => isOn(openDay, range)) : [];

  return (
    <div className="grid gap-3" data-task-calendar="">
      <div className="flex flex-wrap items-center gap-2">
        <button
          aria-label={copy.calendarEarlier}
          className={turnClassName}
          onClick={() => turn(-1)}
          type="button"
        >
          <ChevronLeft size={15} />
        </button>
        <button
          aria-label={copy.calendarLater}
          className={turnClassName}
          onClick={() => turn(1)}
          type="button"
        >
          <ChevronRight size={15} />
        </button>
        <h2 className="font-semibold text-sm" suppressHydrationWarning>
          {new Intl.DateTimeFormat(locale, {
            year: "numeric",
            month: "long",
            timeZone: "UTC",
          }).formatRange(new Date(`${firstDay}T00:00:00Z`), new Date(`${lastDay}T00:00:00Z`))}
        </h2>
        <button
          className="h-8 rounded-md border border-border/70 px-2.5 text-muted-foreground text-xs transition-colors hover:bg-accent hover:text-foreground"
          onClick={() => onTurn(null)}
          type="button"
        >
          {messages.base.calendarToday}
        </button>
        {isReading ? (
          <span className="text-muted-foreground text-xs" role="status">
            {messages.common.loading}
          </span>
        ) : null}
        <div className="ml-auto">{children}</div>
      </div>
      {problem ? <TaskProblem>{problem}</TaskProblem> : null}

      <DndContext
        collisionDetection={dayUnder}
        onDragCancel={letGo}
        onDragEnd={({ over: cell }) => {
          const range = held && cell ? dropRange(held, String(cell.id), today) : null;
          letGo();
          if (held && range) void move(held, range);
        }}
        onDragOver={({ over: cell }) => setOver(cell ? String(cell.id) : null)}
        onDragStart={({ activatorEvent, active }) => {
          const taken = active.data.current as Held;
          setHeld({ ...taken, from: dayAtStart(activatorEvent) ?? taken.from });
        }}
        sensors={sensors}
      >
        <div
          className={`grid gap-4 ${undated.length > 0 ? "lg:grid-cols-[minmax(0,1fr)_14rem]" : ""}`}
        >
          <div className="min-w-0 self-start border-border/60 border-t border-l">
            <div className="grid grid-cols-7">
              {messages.base.calendarWeekdays.map((label) => (
                <div
                  className="truncate border-border/60 border-r border-b bg-muted/20 px-2 py-1.5 text-muted-foreground text-xs max-sm:px-1 max-sm:text-center"
                  key={label}
                >
                  {label}
                </div>
              ))}
            </div>
            {weeks.map((week) => {
              const bars = layOutWeek(week, dated);
              const lanes = Math.max(0, ...bars.map(({ lane }) => lane + 1));
              return (
                <div
                  className="relative grid grid-cols-7 [--lane:1.625rem] max-sm:[--lane:0.5rem]"
                  key={week[0]}
                  style={{
                    minHeight: `calc(3.25rem + ${Math.min(Math.max(lanes, 2), MOST_LANES)} * var(--lane))`,
                  }}
                >
                  {week.map((day) => {
                    const onIt = bars.filter(({ entry }) => isOn(day, entry.range));
                    const hidden = onIt.filter(({ lane }) => lane >= MOST_LANES).length;
                    return (
                      <DayCell
                        count={onIt.length}
                        day={day}
                        hidden={hidden}
                        isOver={day < today}
                        isToday={day === today}
                        isWanted={wanted !== null && isOn(day, wanted)}
                        key={day}
                        label={nameDay(day, { weekday: "long", month: "long", day: "numeric" })}
                        month={
                          day === firstDay || day.endsWith("-01")
                            ? nameDay(day, { month: "short", day: "numeric" })
                            : null
                        }
                        onOpen={() => setOpenDay(day)}
                      />
                    );
                  })}
                  <ul className="pointer-events-none absolute inset-x-0 top-8 grid auto-rows-[var(--lane)] grid-cols-7">
                    {bars
                      .filter(({ lane }) => lane < MOST_LANES)
                      .map((bar) => (
                        <TaskBar
                          bar={bar}
                          from={week[bar.column] as string}
                          isHeld={held?.entry.id === bar.entry.id}
                          key={bar.entry.id}
                          onOpen={() => onOpen(bar.entry.id)}
                        />
                      ))}
                  </ul>
                </div>
              );
            })}
          </div>
          {undated.length > 0 ? (
            <section className="grid grid-cols-1 content-start gap-2" data-task-section="undated">
              <h3 className="flex items-baseline gap-2 font-semibold text-sm">
                {copy.undatedTitle}
                <span className="font-normal text-muted-foreground text-xs tabular-nums">
                  {undated.length}
                </span>
              </h3>
              <p className="text-muted-foreground text-xs max-lg:hidden">{copy.undatedHint}</p>
              <ul className="grid max-h-[36rem] grid-cols-1 gap-1.5 overflow-y-auto">
                {undated.map((entry) => (
                  <UndatedTask
                    entry={entry}
                    from={fromDay}
                    key={entry.id}
                    onOpen={() => onOpen(entry.id)}
                  />
                ))}
              </ul>
            </section>
          ) : null}
        </div>
        <DragOverlay dropAnimation={null}>
          {held?.part === "all" ? (
            <div className="w-max max-w-56 truncate rounded border border-primary bg-card px-2 py-1 text-foreground text-xs shadow-md">
              {held.entry.title}
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      <Dialog
        onOpenChange={(open) => (open ? undefined : setOpenDay(null))}
        open={openDay !== null && !isCovered}
      >
        <DialogContent
          aria-describedby={undefined}
          className="max-h-[calc(100dvh-2rem)] max-w-2xl content-start gap-4 overflow-y-auto bg-card p-5"
          data-task-day-list={openDay ?? ""}
        >
          <DialogTitle className="text-base">
            {openDay ? nameDay(openDay, { weekday: "long", month: "long", day: "numeric" }) : ""}
          </DialogTitle>
          {renderRows(new Set(onOpenDay.map(({ id }) => id)))}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DayCell({
  count,
  day,
  hidden,
  isOver,
  isToday,
  isWanted,
  label,
  month,
  onOpen,
}: {
  count: number;
  day: string;
  /** How many of them have no line of their own. */
  hidden: number;
  isOver: boolean;
  isToday: boolean;
  /** It would fall on this day. */
  isWanted: boolean;
  label: string;
  /** The day with its month, where another month begins. */
  month: string | null;
  onOpen: () => void;
}) {
  const { setNodeRef } = useDroppable({ id: day });
  const number = (
    <span
      className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs tabular-nums ${
        isToday
          ? "bg-primary font-medium text-primary-foreground"
          : isOver
            ? "text-muted-foreground/60"
            : "text-foreground"
      }`}
    >
      {/* There is no room for it on a phone; the heading names the months. */}
      {month ? <span className="whitespace-nowrap max-sm:hidden">{month}</span> : null}
      <span className={month ? "sm:hidden" : undefined}>{Number(day.slice(8))}</span>
    </span>
  );
  return (
    <div
      className={`relative min-w-0 border-border/60 border-r border-b p-1 ${
        isWanted ? "bg-primary/10" : isOver ? "bg-muted/20" : ""
      }`}
      data-task-day={day}
      data-task-day-wanted={isWanted ? "" : undefined}
      ref={setNodeRef}
    >
      {count > 0 ? (
        // On a phone the lines are too thin to press, so the whole day is the button.
        <button
          aria-label={`${label}, ${count}`}
          className="flex rounded-full hover:bg-accent max-sm:absolute max-sm:inset-0 max-sm:items-start max-sm:rounded-none max-sm:p-1"
          onClick={onOpen}
          type="button"
        >
          {number}
        </button>
      ) : (
        <span className="flex">{number}</span>
      )}
      {hidden > 0 ? (
        <button
          aria-hidden
          className="absolute bottom-0.5 left-1 rounded px-1 text-muted-foreground text-xs hover:bg-accent hover:text-foreground max-sm:pointer-events-none"
          onClick={onOpen}
          tabIndex={-1}
          type="button"
        >
          +{hidden}
        </button>
      ) : null}
    </div>
  );
}

function TaskBar({
  bar: { column, endsHere, entry, lane, span, startsHere },
  from,
  isHeld,
  onOpen,
}: {
  bar: Bar<DatedEntry>;
  /** The first day it covers in this week. */
  from: string;
  isHeld: boolean;
  onOpen: () => void;
}) {
  const { copy, locale } = useTaskCopy();
  const { range } = entry;
  const name = [
    entry.title,
    describeDays(entry, locale, new Date()),
    ...(entry.isPersonal ? [copy.calendarPersonal] : []),
  ].join(", ");
  return (
    <li
      className="pointer-events-auto min-w-0 px-0.5 pb-0.5 max-sm:pointer-events-none"
      style={{ gridColumn: `${column + 1} / span ${span}`, gridRow: lane + 1 }}
    >
      {/* The lines between the days must not show through it. */}
      <div className="h-full bg-card">
        <Movable
          className={`group relative flex h-full min-w-0 items-center overflow-hidden text-xs ${
            entry.overdue ? OVERDUE : TONES[entry.tone]
          } ${startsHere ? "rounded-l" : ""} ${endsHere ? "rounded-r" : ""} ${isHeld ? "opacity-50" : ""}`}
          ends={[startsHere, endsHere]}
          held={{ entry, part: "all", from, range }}
          id={`${entry.id}:${from}`}
          name={entry.title}
        >
          <Whose className="ml-1 max-sm:hidden" entry={entry} />
          <OpenTask className="px-1.5 max-sm:hidden" entry={entry} name={name} onOpen={onOpen} />
        </Movable>
      </div>
    </li>
  );
}

/** Nothing on the reader's own part of the space's tasks: those are coloured. */
function Whose({
  className,
  entry: { isPersonal, person },
}: {
  className: string;
  entry: CalendarEntry;
}) {
  if (isPersonal) return <AlarmClock aria-hidden className={`shrink-0 ${className}`} size={12} />;
  return person ? (
    <UserAvatar className={`size-4 ${className}`} fallbackId={null} user={person} />
  ) : null;
}

function UndatedTask({
  entry,
  from,
  onOpen,
}: {
  entry: CalendarEntry;
  from: string;
  onOpen: () => void;
}) {
  const { copy } = useTaskCopy();
  return (
    <li>
      <Movable
        className={`flex min-w-0 items-center rounded py-1 text-xs ${TONES[entry.tone]}`}
        held={{ entry, part: "all", from, range: null }}
        id={entry.id}
        name={entry.title}
      >
        <Whose className="ml-1" entry={entry} />
        <OpenTask
          className="px-1.5"
          entry={entry}
          name={entry.isPersonal ? `${entry.title}, ${copy.calendarPersonal}` : entry.title}
          onOpen={onOpen}
        />
      </Movable>
    </li>
  );
}

function OpenTask({
  className,
  entry: { href, title },
  name,
  onOpen,
}: {
  className: string;
  entry: CalendarEntry;
  name: string;
  onOpen: () => void;
}) {
  const look = `min-w-0 flex-1 truncate text-left ${className}`;
  return href ? (
    <TaskLink
      aria-label={name}
      className={look}
      draggable={false}
      href={href}
      onOpen={onOpen}
      title={name}
    >
      {title}
    </TaskLink>
  ) : (
    <button
      aria-haspopup="dialog"
      aria-label={name}
      className={look}
      onClick={onOpen}
      title={name}
      type="button"
    >
      {title}
    </button>
  );
}

/** The mouse drags it anywhere; fingers and the keyboard use the handle, an end moves by itself. */
function Movable({
  children,
  className,
  ends: [startsHere, endsHere] = [false, false],
  held,
  id,
  name,
}: {
  children: ReactNode;
  className: string;
  /** Whether its first and its last day are on this piece of it. */
  ends?: readonly [boolean, boolean];
  held: Held;
  id: string;
  name: string;
}) {
  const messages = useCoreI18n();
  const { canMove } = held.entry;
  const { attributes, listeners, setActivatorNodeRef, setNodeRef } = useDraggable({
    id: `${id}:all`,
    data: held,
    disabled: !canMove,
  });
  const { onMouseDown, ...handleListeners } = listeners ?? {};
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the mouse has the whole bar, everything else the handle in it.
    <div
      className={`${className} ${canMove ? "cursor-grab" : ""}`}
      data-calendar-task={held.entry.id}
      onMouseDown={(event) => onMouseDown?.(event)}
      ref={setNodeRef}
    >
      {canMove && startsHere ? <End held={held} id={id} part="first" /> : null}
      {canMove ? (
        <button
          {...attributes}
          {...handleListeners}
          aria-label={fmt(messages.base.calendarDragHandle, { record: name })}
          className="inline-flex h-full w-4 shrink-0 touch-none items-center justify-center text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:hidden"
          ref={setActivatorNodeRef}
          title={messages.base.calendarDragHint}
          type="button"
        >
          <GripVertical aria-hidden size={11} />
        </button>
      ) : null}
      {children}
      {canMove && endsHere ? <End held={held} id={id} part="last" /> : null}
    </div>
  );
}

/** One end of a bar, for making it longer or shorter with the mouse or a finger. */
function End({ held, id, part }: { held: Held; id: string; part: "first" | "last" }) {
  const { listeners, setNodeRef } = useDraggable({ id: `${id}:${part}`, data: { ...held, part } });
  return (
    <span
      aria-hidden
      className={`absolute inset-y-0 z-10 w-2 cursor-ew-resize touch-none group-hover:bg-foreground/15 max-sm:hidden ${
        part === "first" ? "left-0" : "right-0"
      }`}
      data-calendar-end={part}
      onMouseDown={(event) => listeners?.onMouseDown?.(event)}
      onTouchStart={(event) => listeners?.onTouchStart?.(event)}
      ref={setNodeRef}
    />
  );
}
