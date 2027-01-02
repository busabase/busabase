"use client";

import { useMutation } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { AgentComputerVO } from "busabase-contract/domains/agents/types";
import { Button } from "kui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "kui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import { Input } from "kui/input";
import { Label } from "kui/label";
import { MoreHorizontal, Pencil, Unplug } from "lucide-react";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { agentComputerMessages } from "../../../i18n/agent-computers";
import { presentCoreError } from "../../../i18n/localize-error";
import { DialogContent } from "../../dashboard/components/localized-dialog-content";
import { useRefreshAgents } from "../hooks/use-refresh-agents";
import { AgentActionConfirmDialog } from "./agent-action-confirm-dialog";

const MAX_NAME = 100;

/** Rename or disconnect one of the person's computers. */
export function ComputerActions({
  computer,
  orpc,
}: {
  computer: AgentComputerVO;
  orpc: BusabaseQueryUtils;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const copy = agentComputerMessages[locale];
  const [open, setOpen] = useState<"rename" | "disconnect" | null>(null);
  const [name, setName] = useState(computer.name);
  const trigger = useRef<HTMLButtonElement>(null);
  const formId = useId();
  const refresh = useRefreshAgents(orpc);
  const onError = (error: unknown) =>
    toast.error(presentCoreError(messages, locale, error, copy.failed));
  const rename = useMutation({
    ...orpc.agents.computers.rename.mutationOptions(),
    onSuccess: async () => {
      await refresh();
      setOpen(null);
    },
    onError,
  });
  const disconnect = useMutation({
    ...orpc.agents.computers.disconnect.mutationOptions(),
    onSuccess: async () => {
      toast.success(fmt(copy.disconnected, { name: computer.name }));
      await refresh();
      setOpen(null);
    },
    onError,
  });
  const next = name.trim();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={fmt(messages.agents.actionsFor, { name: computer.name })}
            className="size-11 sm:size-8"
            ref={trigger}
            size="icon"
            type="button"
            variant="ghost"
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            className="min-h-11 sm:min-h-8"
            onSelect={() => {
              setName(computer.name);
              setOpen("rename");
            }}
          >
            <Pencil aria-hidden="true" className="mr-2 size-4" />
            {copy.renameComputer}
          </DropdownMenuItem>
          <DropdownMenuItem
            className="min-h-11 sm:min-h-8"
            onSelect={() => setOpen("disconnect")}
            variant="destructive"
          >
            <Unplug aria-hidden="true" className="mr-2 size-4" />
            {copy.disconnectComputer}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        onOpenChange={(value) => {
          if (!value && !rename.isPending) setOpen(null);
        }}
        open={open === "rename"}
      >
        <DialogContent
          className="sm:max-w-md"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{copy.renameComputer}</DialogTitle>
            <DialogDescription className="sr-only">{computer.name}</DialogDescription>
          </DialogHeader>
          <form
            className="space-y-2"
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              if (next && !rename.isPending) rename.mutate({ computerId: computer.id, name: next });
            }}
          >
            <Label htmlFor={`${formId}-name`}>{copy.computerName}</Label>
            <Input
              autoFocus
              className="min-h-11 sm:min-h-9"
              id={`${formId}-name`}
              maxLength={MAX_NAME}
              onChange={(event) => setName(event.target.value)}
              value={name}
            />
          </form>
          <DialogFooter>
            <Button
              className="min-h-11 sm:min-h-9"
              disabled={rename.isPending}
              onClick={() => setOpen(null)}
              type="button"
              variant="outline"
            >
              {messages.common.cancel}
            </Button>
            <Button
              className="min-h-11 sm:min-h-9"
              disabled={!next || next === computer.name || rename.isPending}
              form={formId}
              type="submit"
            >
              {rename.isPending ? messages.common.working : copy.save}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AgentActionConfirmDialog
        body={copy.disconnectBody}
        cancelLabel={messages.common.cancel}
        confirmLabel={copy.disconnectComputer}
        onCancel={() => setOpen(null)}
        onConfirm={() => disconnect.mutate({ computerId: computer.id })}
        open={open === "disconnect"}
        pending={disconnect.isPending}
        pendingLabel={messages.common.working}
        title={fmt(copy.disconnectTitle, { name: computer.name })}
      />
    </>
  );
}
