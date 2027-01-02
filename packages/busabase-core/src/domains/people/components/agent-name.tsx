"use client";

import { useQuery } from "@tanstack/react-query";
import { Button } from "kui/button";
import { Bot } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import type { ReactNode } from "react";
import { useCoreI18n } from "../../../i18n";
import { AgentConnectionStatus } from "../../agents/components/agent-connection-status";
import { getAgentConnectionAvailability } from "../../agents/utils/agent-connection-state";
import { openAgentChatTab } from "../../dashboard/components/side-panel-sources";
import { formatUserRefLabel } from "../../dashboard/helpers/format";
import { agentDetailHref } from "../../dashboard/helpers/sidebar-agent-nav-items";
import { fill } from "../../tasks/utils/task-view";
import { usePeopleCopy } from "../hooks/use-person";
import { type IdentityCards, useIdentityCards } from "./identity-cards";
import { IdentityCard, IdentityHover, type IdentityHoverProps } from "./identity-hover";

interface AgentRef {
  name: string;
  slug: string;
}

/** Whatever stands for an agent that is set up in this space. */
export function AgentLink({
  agent,
  children = agent.name,
  ...look
}: Pick<IdentityHoverProps, "className" | "isRepeated" | "within"> & {
  agent: AgentRef;
  children?: ReactNode;
}) {
  const cards = useIdentityCards();
  const words = <span className={look.className}>{children}</span>;
  if (!cards) return words;
  const link = (
    <IdentityHover
      card={<AgentCard agent={agent} cards={cards} />}
      href={agentDetailHref(agent.slug)}
      {...look}
    >
      {children}
    </IdentityHover>
  );
  if (!agent.slug.startsWith("computer:")) return link;
  return (
    <OwnerOnly cards={cards} others={words} slug={agent.slug}>
      {link}
    </OwnerOnly>
  );
}

/** An agent on somebody's computer is theirs alone: to everybody else its page is a dead end. */
function OwnerOnly({
  cards: { orpc },
  children,
  others,
  slug,
}: {
  cards: IdentityCards;
  children: ReactNode;
  others: ReactNode;
  slug: string;
}) {
  // Lists the computers of the person who asks, and nobody else's.
  const { data } = useQuery(
    orpc.agents.connections.list.queryOptions({ input: { scope: "space" } }),
  );
  return data?.some((connection) => connection.slug === slug) ? children : others;
}

/** Which agent it is, whether it can be used, and who connected it. */
function AgentCard({
  agent: { name, slug },
  cards: { orpc },
}: {
  agent: AgentRef;
  cards: IdentityCards;
}) {
  const messages = useCoreI18n();
  const copy = usePeopleCopy();
  // The same list that the sidebar and the page of an agent read.
  const connections = useQuery(
    orpc.agents.connections.list.queryOptions({ input: { scope: "space" } }),
  );
  const { canChat, state, transport } = getAgentConnectionAvailability({
    connections: connections.data,
    error: connections.isError,
    pending: connections.isPending,
    slug,
  });
  const { data: detail } = useQuery({
    ...orpc.agents.connections.detail.queryOptions({ input: { slug } }),
    // An agent on this computer was not connected by anybody.
    enabled: transport === "remote-websocket" && state === "saved",
    retry: false,
    staleTime: 60_000,
  });
  return (
    <IdentityCard
      actions={
        <>
          {canChat ? (
            <Button onClick={() => openAgentChatTab(slug, name)} size="sm" type="button">
              {copy.chat}
            </Button>
          ) : null}
          <Button asChild size="sm" variant="outline">
            <Link href={agentDetailHref(slug)}>{copy.details}</Link>
          </Button>
        </>
      }
      face={
        <span
          aria-hidden
          className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-ai/17 text-ai-strong dark:text-ai-soft"
        >
          <Bot size={20} />
        </span>
      }
      name={name}
    >
      <AgentConnectionStatus state={state} />
      {detail?.connectedBy ? (
        <p>
          {fill(copy.connectedBy, { name: formatUserRefLabel(detail.connectedBy, null, messages) })}
        </p>
      ) : null}
    </IdentityCard>
  );
}
