"use client";

import type { InstallPlanVO } from "busabase-contract/domains/install/types";
import { Alert, AlertDescription, AlertTitle } from "kui/alert";
import { Button } from "kui/button";
import { Check, Copy, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fmt, useCoreI18n } from "../../../i18n";
import {
  buildAgentInstallPrompt,
  buildTemplateSkillUrl,
  isTemplateInstallSource,
  skillNameForSource,
} from "../helpers/agent-install-prompt";
import type { McpGuideEdition } from "./agent-mcp-guides";
import { createSetupSkillUrl } from "./agent-skill-button";

/**
 * "Agent install" — a copyable prompt for the package's supported installer.
 * Templates install space resources through busabase-cli and their local skill
 * through the skills CLI; standalone skills need only the latter.
 *
 * Skill-less packages are the honest edge (spec §4.7): `skills add` would have
 * nothing to install, so rather than print a command that appears to work, the
 * panel says so and points at the other tab.
 */

/** What the copied prompt needs to give the right connection guidance. */
export interface AgentIntegrationTarget {
  /** Cloud OAuth guidance vs Desktop's local no-auth guidance. */
  edition?: McpGuideEdition;
  /** SSR fallback origin, before the panel reads `window.location.origin`. */
  defaultOrigin?: string;
  /** Stable prompt host; undefined keeps host behavior, null disables prompt handoff. */
  promptOrigin?: string | null;
  /** Cloud only: pins the copied setup prompt to the space being installed into. */
  targetSpaceId?: string;
  /** Cloud only: that space's display name, so copied prompts say it instead of the raw id. */
  targetSpaceName?: string;
}

export function AgentInstallPanel({
  plan,
  agentIntegration,
  catalogTemplateId,
  onCreateNode,
}: {
  plan: InstallPlanVO;
  /** Set when this package is a template of this deployment's own catalog. */
  catalogTemplateId?: string;
  agentIntegration?: AgentIntegrationTarget;
  /**
   * Opens the host's "New item" modal. This tab's only instruction is "paste
   * this into your agent", so a user who has not set one up yet has nowhere to
   * go from here — including on the no-skill branch below, where the tab has
   * nothing to offer at all.
   */
  onCreateNode?: () => void;
}) {
  const messages = useCoreI18n();
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState(agentIntegration?.defaultOrigin ?? "http://localhost:15419");
  const promptRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  // A package with no skill node carries no manual — `counts.skills` is the
  // plan's own answer, so this stays true for packages the catalog never saw.
  const hasSkill = plan.counts.skills > 0;
  const isTemplate = isTemplateInstallSource(plan.source);
  const appName = skillNameForSource(plan.source) ?? plan.package.name;
  const edition = agentIntegration?.edition ?? "desktop";
  // A stray targetSpaceId from a host must never leak into Desktop guidance.
  const targetSpaceId = edition === "cloud" ? agentIntegration?.targetSpaceId : undefined;
  // Cloud publishes a guide per catalog template; Desktop and other repositories have none.
  const templateLinkId = edition === "cloud" ? catalogTemplateId : undefined;
  const buildPromptForOrigin = (promptOrigin: string) =>
    templateLinkId
      ? fmt(messages.install.agentTemplateLinkPrompt, {
          url: buildTemplateSkillUrl(promptOrigin, templateLinkId, targetSpaceId),
        })
      : buildAgentInstallPrompt({
          source: plan.source,
          packageName: plan.package.name,
          setupUrl: createSetupSkillUrl(promptOrigin, edition, true, targetSpaceId),
          targetSpaceId,
          template: isTemplate
            ? messages.install.agentTemplatePromptBody
            : messages.install.agentPromptBody,
          // Shared verbatim with the node Agent-prompts dialog, so the "am I even
          // connected?" instruction is one string rather than two that drift.
          connectionCheck: messages.agentPrompts.connectionCheck,
          fmt,
        });
  const promptOrigin = agentIntegration?.promptOrigin;
  const prompt = promptOrigin === null ? "" : buildPromptForOrigin(promptOrigin ?? origin);

  const copy = async () => {
    if (promptOrigin === null) return;
    try {
      // The textarea has an SSR-safe fallback URL. At the moment of copying,
      // prefer the explicit stable prompt host; otherwise rebuild from the browser
      // origin so an SSR placeholder dev URL cannot reach the user's agent.
      await navigator.clipboard.writeText(
        buildPromptForOrigin(promptOrigin ?? window.location.origin),
      );
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // No clipboard permission, or a non-secure origin (a Desktop build reached
      // over plain http from another machine). Select the text so the user can
      // copy it by hand — the whole tab is that one paste, so a silent no-op
      // here would be the feature failing.
      promptRef.current?.select();
    }
  };

  const createManuallyLink = onCreateNode ? (
    <button
      className="self-start text-muted-foreground text-xs underline underline-offset-4 transition hover:text-foreground"
      onClick={onCreateNode}
      type="button"
    >
      {messages.install.createManually}
    </button>
  ) : null;

  if (!hasSkill) {
    return (
      <div className="flex flex-col gap-3">
        <Alert>
          <TriangleAlert className="size-4" />
          <AlertTitle>{messages.install.agentNoSkillTitle}</AlertTitle>
          <AlertDescription>{messages.install.agentNoSkillBody}</AlertDescription>
        </Alert>
        {createManuallyLink}
      </div>
    );
  }

  if (promptOrigin === null) {
    return (
      <p role="alert" className="text-muted-foreground text-sm">
        {messages.install.installUnavailable}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-foreground text-sm">
        {fmt(isTemplate ? messages.install.agentTemplateIntro : messages.install.agentIntro, {
          name: appName,
        })}
      </p>

      <div className="flex flex-col gap-2">
        <span className="font-medium text-foreground text-sm">
          {messages.install.agentPromptLabel}
        </span>
        <textarea
          ref={promptRef}
          className={`${templateLinkId ? "min-h-20" : "min-h-40"} resize-none rounded-md border border-border bg-muted/30 p-3 font-mono text-foreground text-xs leading-relaxed outline-none`}
          readOnly
          value={prompt}
        />
        <div className="flex justify-end">
          <Button className="shrink-0" onClick={() => void copy()}>
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
            {copied ? messages.agentPrompts.copied : messages.agentPrompts.copy}
          </Button>
        </div>
      </div>
      {createManuallyLink}
    </div>
  );
}
