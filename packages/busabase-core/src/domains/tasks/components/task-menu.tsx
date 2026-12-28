"use client";

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { TaskVO } from "busabase-contract/domains/tasks/types";
import type { UserRefVO } from "busabase-contract/types";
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
import { fill, isTaskClosed } from "../utils/task-view";
import { PersonPicker } from "./person-picker";

interface Props {
  orpc: BusabaseQueryUtils;
  task: TaskVO;
  actions: ReturnType<typeof useTaskActions>;
  /** Shown here only when it is not the card's main button already. */
  onComplete?: () => void;
}

/** Everything about a task that is not the one thing to do now. */
export function TaskMenu({ actions, onComplete, orpc, task }: Props) {
  const { copy } = useTaskCopy();
  const [asking, setAsking] = useState<"hand-over" | "call-off" | "limit" | null>(null);
  const { permissions } = task;
  const canLimit = permissions.edit && task.visibility === "public";
  const close = () => setAsking(null);

  if (
    isTaskClosed(task) ||
    !(onComplete || permissions.reassign || permissions.cancel || canLimit)
  ) {
    return null;
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            aria-label={copy.more}
            className="-mt-1 -mr-1 shrink-0 rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
            data-task-menu=""
            type="button"
          >
            <MoreHorizontal size={16} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {onComplete ? (
            <DropdownMenuItem onSelect={onComplete}>{copy.complete}</DropdownMenuItem>
          ) : null}
          {permissions.reassign ? (
            <DropdownMenuItem onSelect={() => setAsking("hand-over")}>
              {copy.handOver}
            </DropdownMenuItem>
          ) : null}
          {canLimit ? (
            <DropdownMenuItem onSelect={() => setAsking("limit")}>{copy.limit}</DropdownMenuItem>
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
        <HandOverDialog
          isPending={actions.isPending}
          onClose={close}
          onConfirm={(person) => actions.change({ assignee: person.id }, { onSettled: close })}
          orpc={orpc}
          task={task}
        />
      ) : null}
    </>
  );
}

function HandOverDialog({
  isPending,
  onClose,
  onConfirm,
  orpc,
  task,
}: {
  isPending: boolean;
  onClose: () => void;
  onConfirm: (person: UserRefVO) => void;
  orpc: BusabaseQueryUtils;
  task: TaskVO;
}) {
  const messages = useCoreI18n();
  const { copy, nameOf } = useTaskCopy();
  const [chosen, setChosen] = useState<UserRefVO[]>([]);
  const [person] = chosen;
  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open>
      <DialogContent aria-describedby={undefined} className="max-w-sm gap-4 bg-card p-4">
        <DialogTitle className="text-base">{copy.handOverTitle}</DialogTitle>
        <PersonPicker
          content={task.place}
          excludeId={task.assignee?.id}
          onChange={setChosen}
          orpc={orpc}
          single
          startsOpen
          value={chosen}
        />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} size="sm" type="button" variant="ghost">
            {messages.common.cancel}
          </Button>
          <Button
            disabled={!person || isPending}
            onClick={() => person && onConfirm(person)}
            size="sm"
            type="button"
          >
            {person ? fill(copy.handOverConfirm, { name: nameOf(person) }) : copy.handOver}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
