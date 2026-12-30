"use client";

import { useRef, useState } from "react";
import { DayTimePicker } from "../../dashboard/components/day-time-picker";
import { useTaskCopy } from "../hooks/use-task-copy";
import { changeDays, type TaskDays } from "../utils/task-days";
import { describeDay, localDay } from "../utils/task-view";

interface Props {
  className: string;
  days: TaskDays;
  disabled?: boolean;
  id: string;
  /** What the last day is called, for somebody who cannot see it. */
  label: string;
  /** Null without a day: then the button asks for one. */
  text?: string | null;
  onChange: (days: TaskDays) => void;
  /** Opens the first day as it appears, and hears when that is over. */
  adding?: { onDone: () => void };
}

/** The day it is due, and before it the first one when it takes several. */
export function DaysPicker({
  adding,
  className,
  days,
  disabled,
  id,
  label,
  onChange,
  text,
}: Props) {
  const { copy, locale } = useTaskCopy();
  const { dueDate, startDate } = days;
  const name = (day: string | null) => day && describeDay(day, locale, new Date());
  const change = (wanted: Partial<TaskDays>) => onChange(changeDays(days, wanted));
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
      {dueDate && (startDate || adding) ? (
        <>
          <DayTimePicker
            ariaLabel={copy.firstDay}
            className={className}
            dataAttributes={{ "data-task-first-day": startDate ?? "" }}
            day={startDate ?? ""}
            disabled={disabled}
            id={`${id}-first`}
            includeTime={false}
            maxDay={dueDate}
            onClear={() => change({ startDate: null })}
            onPick={(day) => {
              change({ startDate: day });
              adding?.onDone();
            }}
            popover={
              adding && !startDate
                ? { open: true, onOpenChange: (open) => (open ? undefined : adding.onDone()) }
                : undefined
            }
            text={name(startDate)}
            time=""
          />
          <span aria-hidden className="text-muted-foreground">
            –
          </span>
        </>
      ) : null}
      <DayTimePicker
        ariaLabel={label}
        className={className}
        dataAttributes={{ "data-task-due": dueDate ?? "" }}
        day={dueDate ?? ""}
        disabled={disabled}
        id={id}
        includeTime={false}
        minDay={localDay(new Date())}
        onClear={() => change({ dueDate: null })}
        onPick={(day) => change({ dueDate: day })}
        text={text && !startDate ? text : name(dueDate)}
        time=""
      />
    </span>
  );
}

/** Whether the first day is being added right now. Only something with a last day can have one. */
export function useAddFirstDay({ dueDate, startDate }: TaskDays) {
  const [isAdding, setIsAdding] = useState(false);
  const isChosen = useRef(false);
  const add = () => setIsAdding(true);
  return {
    canAdd: Boolean(dueDate) && !startDate,
    add,
    /** From a menu: it takes the cursor back as it closes, which would close the days again. */
    menu: {
      onSelect: () => {
        isChosen.current = true;
      },
      onCloseAutoFocus: (event: Event) => {
        if (!isChosen.current) return;
        isChosen.current = false;
        event.preventDefault();
        add();
      },
    },
    adding: isAdding ? { onDone: () => setIsAdding(false) } : undefined,
  };
}
