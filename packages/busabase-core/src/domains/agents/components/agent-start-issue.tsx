"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { fmt, useCoreLocale } from "../../../i18n";
import { agentComputerMessages } from "../../../i18n/agent-computers";
import type { AgentStartIssue } from "../utils/agent-reply-issue";
import { agentComputersQueryOptions } from "./computer-agents-section";
import { CopyCommand } from "./copy-command";

/** Why this chat is not open yet on the person's computer, and what to do there. */
export function AgentStartIssueNotice({
  issue,
  slug,
  agentName,
  orpc,
}: {
  issue: AgentStartIssue;
  slug: string;
  agentName: string;
  orpc: BusabaseQueryUtils;
}) {
  const copy = agentComputerMessages[useCoreLocale()];
  const { data } = useQuery(agentComputersQueryOptions(orpc));
  const computer = data?.computers.find((item) => item.agents.some((agent) => agent.slug === slug));
  const agent = computer?.agents.find((item) => item.slug === slug);
  const names = { agent: agent?.name ?? agentName, computer: computer?.name ?? copy.yourComputer };
  return (
    <section
      className="min-w-0 shrink-0 space-y-2 border-b bg-muted/40 px-4 py-3 text-sm"
      data-testid="agent-start-issue"
      role="status"
    >
      <p>{fmt(copy.startIssues[issue], names)}</p>
      {issue === "sign_in" && agent?.signIn ? (
        <div className="space-y-1">
          <p className="text-muted-foreground text-xs">{fmt(copy.signInCommand, names)}</p>
          <CopyCommand command={agent.signIn} />
        </div>
      ) : null}
      {agent && issue !== "usage_limit" ? (
        <a
          className="inline-flex min-h-11 items-center text-xs underline underline-offset-4 sm:min-h-0"
          href={agent.setupUrl}
          rel="noreferrer"
          target="_blank"
        >
          {copy.setupGuide}
        </a>
      ) : null}
    </section>
  );
}
