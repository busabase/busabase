"use client";

import type { AgentCatalogEntryVO } from "busabase-contract/domains/agents/types";
import { Cloud, Monitor } from "lucide-react";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { agentComputerMessages } from "../../../i18n/agent-computers";

export function TransportBadge({
  transport,
  slug,
}: {
  transport: AgentCatalogEntryVO["transport"];
  /** An agent on the person's own computer is remote to the server, not to them. */
  slug?: string;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const local = transport === "local-subprocess";
  const own = slug?.startsWith("computer:") ?? false;
  const Icon = local || own ? Monitor : Cloud;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-muted-foreground text-xs">
      <Icon className="size-3" />
      {local
        ? messages.agents.local
        : own
          ? agentComputerMessages[locale].yourComputer
          : messages.agents.remote}
    </span>
  );
}
