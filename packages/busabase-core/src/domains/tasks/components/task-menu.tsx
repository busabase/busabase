"use client";

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { TaskVO } from "busabase-contract/domains/tasks/types";
import { Button } from "kui/button";
import { Dialog, DialogContent, DialogTitle } from "kui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import { MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { ConfirmActionDialog } from "../../dashboard/components/primitives";
import type { useTaskActions } from "../hooks/use-task-actions";
import { useTaskCopy } from "../hooks/use-task-copy";
import { fill, isTaskClosed, nameFinish, nextInTask } from "../utils/task-view";
import type { useAddFirstDay } from "./days-picker";
import { type Asked, PersonPicker } from "./person-picker";

interface Props {
  orpc: BusabaseQueryUtils;
  task: TaskVO;
  actions: ReturnType<typeof useTaskActions>;
  /** Only when it is not a button already. */
  onComplete?: () => void;
  /** Only for one that has a last day and no first. */
  firstDay?: ReturnType<typeof useAddFirstDay>["menu"];
  /** There is a button for that already. */
  hidesHandOver?: boolean;
}

/** Everything about a task that is not the one thing to do now. */
export function TaskMenu({ actions, firstDay, hidesHandOver, onComplete, orpc, task }: Props) {
  const { copy } = useTaskCopy();
  const [asking, setAsking] = useState<"hand-over" | "call-off" | "limit" | null>(null);
  const { permissions } = task;
  const canLimit = permissions.edit && task.assignee !== null && task.visibility === "public";
  const canHandOver = permissions.reassign && !hidesHandOver;
  const close = () => setAsking(null);

  if (
    isTaskClosed(task) ||
    !(onComplete || firstDay || canHandOver || permissions.leave || permissions.cancel || canLimit)
  ) {
    return null;
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            aria-label={copy.more}
            className="-my-1 -mr-1 shrink-0 rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
            data-task-menu=""
            type="button"
          >
            <MoreHorizontal size={16} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onCloseAutoFocus={firstDay?.onCloseAutoFocus}>
          {onComplete ? (
            <DropdownMenuItem onSelect={onComplete}>{nameFinish(task, copy)}</DropdownMenuItem>
          ) : null}
          {canHandOver ? (
            <DropdownMenuItem onSelect={() => setAsking("hand-over")}>
              {task.assignee ? copy.handOver : copy.assign}
            </DropdownMenuItem>
          ) : null}
          {firstDay ? (
            <DropdownMenuItem onSelect={firstDay.onSelect}>{copy.addFirstDay}</DropdownMenuItem>
          ) : null}
          {canLimit ? (
            <DropdownMenuItem onSelect={() => setAsking("limit")}>{copy.limit}</DropdownMenuItem>
          ) : null}
          {permissions.leave ? (
            <DropdownMenuItem onSelect={() => actions.change({ leave: true })}>
              {copy.leave}
            </DropdownMenuItem>
          ) : null}
          {permissions.cancel ? (
            <DropdownMenuItem onSelect={() => setAsking("call-off")} variant="destructive">
              {copy.callOff}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmActionDialog
        body={copy.limitBody}
        confirmLabel={copy.limitConfirm}
        destructive={false}
        onCancel={close}
        onConfirm={() => actions.change({ visibility: "involved" }, { onSettled: close })}
        open={asking === "limit"}
        pending={actions.isPending}
        title={`${copy.limit}?`}
      />
      <ConfirmActionDialog
        body={copy.callOffBody}
        confirmLabel={copy.callOff}
        onCancel={close}
        onConfirm={() => actions.change({ status: "cancelled" }, { onSettled: close })}
        open={asking === "call-off"}
        pending={actions.isPending}
        title={`${copy.callOff}?`}
      />
      {asking === "hand-over" ? (
        <HandOverDialog actions={actions} onClose={close} orpc={orpc} task={task} />
      ) : null}
    </>
  );
}

export function HandOverDialog({
  actions,
  isNext = false,
  onClose,
  orpc,
  task,
}: {
  actions: Props["actions"];
  /** Several do it in turn: whoever joined comes first, and the only other one is chosen already. */
  isNext?: boolean;
  onClose: () => void;
  orpc: BusabaseQueryUtils;
  task: TaskVO;
}) {
  const messages = useCoreI18n();
  const { copy, nameOf } = useTaskCopy();
  const joined = isNext ? nextInTask(task) : (task.participants ?? []);
  const [only, ...more] = joined;
  const next = isNext && only && more.length === 0 ? only : null;
  const [chosen, setChosen] = useState<Asked[]>(next ? [{ person: next }] : []);
  const [asked] = chosen;
  // It is not the dialog's own button that opens it, so it would not know where to go back to.
  const [openedFrom] = useState(() => document.activeElement);
  const handOver = ({ person, team }: Asked) =>
    actions.change(person ? { assignee: person.id } : { team: team.id }, { onSettled: onClose });
  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open>
      <DialogContent
        aria-describedby={undefined}
        className="max-w-sm gap-4 bg-card p-4"
        onCloseAutoFocus={(event) => {
          if (!(openedFrom instanceof HTMLElement) || !openedFrom.isConnected) return;
          event.preventDefault();
          openedFrom.focus();
        }}
      >
        <DialogTitle className="text-base">
          {isNext ? copy.passOnTitle : task.assignee ? copy.handOverTitle : copy.assignTitle}
        </DialogTitle>
        <PersonPicker
          content={task.place}
          excludeIds={[(task.assignee ?? task.team)?.id, isNext ? task.turn?.id : undefined]}
          joined={joined}
          onChange={setChosen}
          orpc={orpc}
          single
          startsOpen={!next}
          value={chosen}
        />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} size="sm" type="button" variant="ghost">
            {messages.common.cancel}
          </Button>
          <Button
            disabled={!asked || actions.isPending}
            onClick={() => asked && handOver(asked)}
            size="sm"
            type="button"
          >
            {asked
              ? fill(task.assignee ? copy.handOverConfirm : copy.create, {
                  name: asked.person ? nameOf(asked.person) : asked.team.name,
                })
              : isNext
                ? copy.passOn
                : task.assignee
                  ? copy.handOver
                  : copy.assign}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
