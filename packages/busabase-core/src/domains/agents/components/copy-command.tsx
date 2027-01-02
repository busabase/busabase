"use client";

import { Button } from "kui/button";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useCoreLocale } from "../../../i18n";
import { agentComputerMessages } from "../../../i18n/agent-computers";

/** Copies `text` and says so on the button for a moment. */
export function CopyTextButton({
  text,
  label,
  variant = "outline",
}: {
  text: string;
  label: string;
  variant?: "default" | "outline";
}) {
  const copy = agentComputerMessages[useCoreLocale()];
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      className="min-h-11 shrink-0 sm:min-h-9"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
        } catch {
          toast.error(copy.copyFailed);
        }
      }}
      size="sm"
      type="button"
      variant={variant}
    >
      {copied ? (
        <Check aria-hidden="true" className="size-4" />
      ) : (
        <Copy aria-hidden="true" className="size-4" />
      )}
      <span aria-live="polite">{copied ? copy.copied : label}</span>
    </Button>
  );
}

/** One command to run on a computer, always readable in full, with its copy button. */
export function CopyCommand({ command }: { command: string }) {
  const copy = agentComputerMessages[useCoreLocale()];
  return (
    <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
      <code className="min-w-0 flex-1 rounded-md bg-muted px-3 py-2 font-mono text-xs leading-5 [overflow-wrap:anywhere]">
        {command}
      </code>
      <CopyTextButton label={copy.copyCommand} text={command} />
    </div>
  );
}
