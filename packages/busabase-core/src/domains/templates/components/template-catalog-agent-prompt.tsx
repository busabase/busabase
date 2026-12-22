"use client";

import { Button } from "kui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "kui/dialog";
import { Bot, Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fmt, useCoreI18n } from "../../../i18n";
import type { AgentIntegrationTarget } from "../../dashboard/components/agent-install-panel";
import { createSetupSkillUrl } from "../../dashboard/components/agent-skill-button";
import {
  buildTemplateCatalogAgentPrompt,
  type TemplateCatalogSource,
} from "../utils/catalog-agent-prompt";

/**
 * "Let my agent pick one" — the Template Center home's agent hand-off.
 *
 * A template's own page already has a copyable install prompt. Someone on the
 * gallery has not chosen yet, so this prompt hands the choosing to the agent
 * too: it reads the catalog, asks what the user wants done, recommends a few,
 * and installs the one they pick. Shared by the Dashboard Template Center and
 * the public gallery.
 */
export function TemplateCatalogAgentPrompt({
  catalog,
  agentIntegration,
}: {
  catalog: TemplateCatalogSource;
  agentIntegration?: AgentIntegrationTarget;
}) {
  const messages = useCoreI18n();
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState(agentIntegration?.defaultOrigin ?? "http://localhost:15419");
  const promptRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const edition = agentIntegration?.edition ?? "desktop";
  // A stray targetSpaceId from a host must never leak into Desktop guidance.
  const targetSpaceId = edition === "cloud" ? agentIntegration?.targetSpaceId : undefined;
  const promptOrigin = agentIntegration?.promptOrigin;
  const buildPrompt = (from: string) =>
    buildTemplateCatalogAgentPrompt({
      ...catalog,
      template: messages.templates.agentPromptBody,
      connectionCheck: messages.agentPrompts.connectionCheck,
      setupUrl: createSetupSkillUrl(from, edition, true, targetSpaceId),
      targetSpaceId,
      fmt,
    });

  // `null` means the host has no prompt hand-off at all (see AgentIntegrationTarget).
  if (promptOrigin === null) return null;
  const prompt = buildPrompt(promptOrigin ?? origin);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(buildPrompt(promptOrigin ?? window.location.origin));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // No clipboard permission or a non-secure origin: select it for a manual copy.
      promptRef.current?.select();
    }
  };

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" data-template-catalog-agent-prompt="trigger">
          <Bot className="size-4" aria-hidden="true" />
          {messages.templates.agentPromptButton}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{messages.templates.agentPromptTitle}</DialogTitle>
          <DialogDescription>{messages.templates.agentPromptDescription}</DialogDescription>
        </DialogHeader>
        <textarea
          ref={promptRef}
          aria-label={messages.templates.agentPromptTitle}
          className="min-h-64 resize-none rounded-md border border-border bg-muted/30 p-3 font-mono text-foreground text-xs leading-relaxed outline-none"
          readOnly
          value={prompt}
        />
        <div className="flex justify-end">
          <Button onClick={() => void copy()} aria-live="polite">
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
            {copied ? messages.agentPrompts.copied : messages.agentPrompts.copy}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
