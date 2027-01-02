"use client";

import type { MachineVO } from "@acprouter/contract";
import { Button } from "kui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "kui/dialog";
import { useMemo, useState } from "react";
import { type BridgeRecoveryState, formatBridgeLastSeen } from "../utils/bridge-recovery";

interface BridgeRecoveryDialogProps {
  agentLabel: string;
  machine: MachineVO | null;
  directory: string | null;
  recoveryState: BridgeRecoveryState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const CLI_PREFIX = "npx @acprouter/cli@latest";

export function BridgeRecoveryDialog({
  agentLabel,
  machine,
  directory,
  recoveryState,
  open,
  onOpenChange,
}: BridgeRecoveryDialogProps) {
  const [copied, setCopied] = useState<"all" | "restart" | "error" | null>(null);
  const lastSeenLabel = formatBridgeLastSeen(machine?.lastSeenAt);
  const steps = useMemo(
    () =>
      [
        `${CLI_PREFIX} status`,
        "# If the bridge is stopped or has a stale PID",
        `${CLI_PREFIX} connect`,
        "# If it is running but remains disconnected",
        `${CLI_PREFIX} restart`,
        "# For more detail",
        `${CLI_PREFIX} logs -n 50 -f`,
      ].join("\n"),
    [],
  );
  const restartCommand = `${CLI_PREFIX} restart`;

  const copy = async (value: string, kind: "all" | "restart") => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setCopied("error");
    }
  };

  const title =
    recoveryState === "reconnecting" ? "Reconnect this computer" : "Connection needs attention";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setCopied(null);
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            The local bridge for &quot;{agentLabel}&quot; reconnects automatically after a short
            network drop. These commands run on the computer where the agent is installed.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 text-sm">
          {machine && (
            <div className="rounded-md bg-muted p-3 text-muted-foreground">
              <p>
                <span className="font-medium text-foreground">Computer</span> {machine.label}
              </p>
              {directory && <p>Directory {directory}</p>}
              {lastSeenLabel && <p>Last seen {lastSeenLabel}</p>}
            </div>
          )}
          {recoveryState === "reconnecting" ? (
            <p>
              The bridge is expected to retry automatically. Keep the computer awake and connected
              to the network before restarting it.
            </p>
          ) : (
            <p>
              Start with <code>status</code>. Use <code>connect</code> when the saved bridge is
              stopped. Use <code>restart</code> when the process is running but the Router
              connection stays disconnected.
            </p>
          )}

          <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">
            <code>{steps}</code>
          </pre>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => copy(steps, "all")}>
              {copied === "all" ? "Copied" : "Copy recovery steps"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => copy(restartCommand, "restart")}>
              {copied === "restart" ? "Copied" : "Copy restart command"}
            </Button>
          </div>
          {copied === "error" && (
            <p className="text-sm text-destructive" role="alert">
              Could not copy the command. Select it from the code block instead.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            If the CLI is installed globally, you can replace the `npx @acprouter/cli@latest` prefix
            with `acprouter`.
          </p>
          <p className="text-xs text-muted-foreground">
            If the CLI reports that no enrollment is saved, use Add to create a new computer
            enrollment command.
          </p>
          <p className="text-xs text-muted-foreground">
            Restarting closes the current bridge and may interrupt active sessions. The dashboard
            cannot restart a process on your computer remotely.
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
