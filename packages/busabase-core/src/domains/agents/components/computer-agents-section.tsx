"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { AgentComputerVO, AgentOnComputerVO } from "busabase-contract/domains/agents/types";
import { Button } from "kui/button";
import { Input } from "kui/input";
import { ChevronDown, Loader2, Monitor, Plus, Search } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { fmt, useCoreI18n, useCoreLocale, useCoreProductName } from "../../../i18n";
import { agentComputerMessages } from "../../../i18n/agent-computers";
import { presentCoreError } from "../../../i18n/localize-error";
import { formatRelativeTime } from "../../dashboard/helpers/format";
import { useRefreshAgents } from "../hooks/use-refresh-agents";
import { ComputerActions } from "./computer-actions";
import { CopyCommand, CopyTextButton } from "./copy-command";

/** Short enough that a computer shows up while the person is still looking at the page. */
const REFRESH_MS = 4000;
/** A new computer that is not online by then is offline. */
const ARRIVING_MS = 60_000;

export const agentComputersQueryOptions = (orpc: BusabaseQueryUtils) => ({
  ...orpc.agents.computers.list.queryOptions(),
  refetchInterval: REFRESH_MS,
});

function ConnectGuide({ command }: { command: string }) {
  const copy = agentComputerMessages[useCoreLocale()];
  const product = useCoreProductName();
  return (
    <div className="space-y-4 rounded-lg border p-4" data-testid="connect-computer-guide">
      <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <p className="min-w-0 text-sm">{copy.pasteToAgent}</p>
        <CopyTextButton
          label={copy.copyPrompt}
          text={fmt(copy.prompt, { product, command })}
          variant="default"
        />
      </div>
      <div className="space-y-2">
        <p className="text-muted-foreground text-sm">{copy.runInTerminal}</p>
        <CopyCommand command={command} />
      </div>
      <p className="text-muted-foreground text-xs">{copy.confirmHint}</p>
      <p className="flex items-center gap-2 text-sm" role="status">
        <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
        {copy.waiting}
      </p>
    </div>
  );
}

function InstallSteps({ agent, computer }: { agent: AgentOnComputerVO; computer: string }) {
  const copy = agentComputerMessages[useCoreLocale()];
  return (
    <div className="space-y-2 pt-1 pb-2 text-xs">
      {agent.install ? (
        <>
          <p className="text-muted-foreground">{fmt(copy.installHint, { name: computer })}</p>
          <CopyCommand command={agent.install} />
        </>
      ) : null}
      {agent.signIn ? (
        <>
          <p className="text-muted-foreground">{copy.signInHint}</p>
          <CopyCommand command={agent.signIn} />
        </>
      ) : null}
      <a
        className="inline-flex min-h-11 items-center underline underline-offset-4 sm:min-h-0"
        href={agent.setupUrl}
        rel="noreferrer"
        target="_blank"
      >
        {copy.setupGuide}
      </a>
    </div>
  );
}

function AgentRow({
  agent,
  computer,
  starting,
  disabled,
  error,
  onStart,
}: {
  agent: AgentOnComputerVO;
  computer: AgentComputerVO;
  starting: boolean;
  disabled: boolean;
  error: string | null;
  onStart: () => void;
}) {
  const copy = agentComputerMessages[useCoreLocale()];
  const [installing, setInstalling] = useState(false);
  const stepsId = useId();
  const missing = agent.state === "not_installed";
  return (
    <li className="py-2" data-agent-slug={agent.slug} data-testid="computer-agent">
      <div className="flex min-w-0 items-center gap-3">
        <span className="min-w-0 flex-1 break-words text-sm">
          <span className="font-medium">{agent.name}</span>
          {agent.alias ? <span className="text-muted-foreground"> · {agent.alias}</span> : null}
          {missing ? (
            <span className="block text-muted-foreground text-xs">{copy.notInstalled}</span>
          ) : null}
        </span>
        {missing ? (
          <Button
            aria-controls={stepsId}
            aria-expanded={installing}
            className="min-h-11 shrink-0 sm:min-h-8"
            onClick={() => setInstalling((open) => !open)}
            size="sm"
            type="button"
            variant="ghost"
          >
            {copy.howToInstall}
          </Button>
        ) : (
          <Button
            className="min-h-11 shrink-0 sm:min-h-8"
            disabled={disabled || !computer.online || agent.state === "update_needed"}
            onClick={onStart}
            size="sm"
            type="button"
            variant="outline"
          >
            {starting ? copy.starting : copy.startChat}
          </Button>
        )}
      </div>
      {missing && installing ? (
        <div id={stepsId}>
          <InstallSteps agent={agent} computer={computer.name} />
        </div>
      ) : null}
      {error ? (
        <p className="pt-1 text-rejected-strong text-xs dark:text-rejected-soft" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

const matches = (agent: AgentOnComputerVO, query: string) =>
  `${agent.name} ${agent.alias ?? ""}`.toLowerCase().includes(query.trim().toLowerCase());

/** Ready to use first, then what people know; the server's order inside each. */
const byUsefulness = (a: AgentOnComputerVO, b: AgentOnComputerVO) =>
  Number(b.state === "ready") - Number(a.state === "ready") ||
  Number(b.featured) - Number(a.featured);

function ComputerPanel({
  arriving,
  computer,
  command,
  orpc,
  onConnected,
}: {
  /** Just registered, and its line is not up yet. */
  arriving: boolean;
  computer: AgentComputerVO;
  command: string | null;
  orpc: BusabaseQueryUtils;
  onConnected: (slug: string) => void;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const copy = agentComputerMessages[locale];
  const product = useCoreProductName();
  const refresh = useRefreshAgents(orpc);
  const [showMore, setShowMore] = useState(false);
  const [query, setQuery] = useState("");
  const moreId = useId();
  const start = useMutation({
    mutationFn: async (agent: AgentOnComputerVO) => {
      if (!agent.added)
        await orpc.agents.computers.addAgent.call({
          computerId: computer.id,
          agentSlug: agent.agentSlug,
        });
      return orpc.agents.sessions.create.call({ slug: agent.slug });
    },
    onSuccess: (session) => {
      void refresh();
      onConnected(session.slug);
    },
  });
  const here = computer.agents.filter((agent) => agent.added);
  const others = computer.agents.filter((agent) => !agent.added).sort(byUsefulness);
  const found = others.filter((agent) => matches(agent, query));
  const row = (agent: AgentOnComputerVO) => (
    <AgentRow
      agent={agent}
      computer={computer}
      disabled={start.isPending}
      error={
        start.isError && start.variables?.slug === agent.slug
          ? presentCoreError(messages, locale, start.error, copy.startFailed)
          : null
      }
      key={agent.slug}
      onStart={() => start.mutate(agent)}
      starting={start.isPending && start.variables?.slug === agent.slug}
    />
  );
  return (
    <section
      aria-label={computer.name}
      className="rounded-lg border"
      data-online={computer.online}
      data-testid="agent-computer"
    >
      <header className="flex min-w-0 items-center gap-2 border-b py-2 pr-2 pl-4">
        <Monitor aria-hidden="true" className="size-4 shrink-0" />
        <h3 className="min-w-0 break-words font-medium text-sm">{computer.name}</h3>
        <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-xs">
          {arriving ? (
            <Loader2
              aria-hidden="true"
              className="size-3 animate-spin motion-reduce:animate-none"
            />
          ) : (
            <span
              aria-hidden="true"
              className={`size-2 rounded-full ${computer.online ? "bg-merged-strong dark:bg-merged-soft" : "border border-muted-foreground"}`}
            />
          )}
          <span className="inline-block first-letter:uppercase">
            {arriving
              ? messages.agents.statusConnecting
              : computer.online
                ? copy.online
                : copy.offline}
          </span>
        </span>
        <span className="ml-auto">
          <ComputerActions computer={computer} orpc={orpc} />
        </span>
      </header>
      <div className="px-4 py-2">
        {!arriving && (!computer.online || computer.updateNeeded) ? (
          <div className="space-y-2 py-2 text-xs" role="status">
            {!computer.online && computer.lastSeenAt ? (
              <p>{fmt(copy.lastSeen, { time: formatRelativeTime(computer.lastSeenAt, locale) })}</p>
            ) : null}
            <p className="text-muted-foreground">
              {computer.online ? fmt(copy.updateHint, { product }) : copy.offlineHint}
            </p>
            {command ? <CopyCommand command={command} /> : null}
          </div>
        ) : null}
        {here.length > 0 ? (
          <ul className="divide-y">{here.map(row)}</ul>
        ) : (
          <p className="py-2 text-muted-foreground text-sm">{copy.noAgents}</p>
        )}
        {others.length > 0 ? (
          <>
            <Button
              aria-controls={moreId}
              aria-expanded={showMore}
              className="-ml-3 min-h-11 text-muted-foreground sm:min-h-9"
              onClick={() => setShowMore((open) => !open)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <ChevronDown
                aria-hidden="true"
                className={`size-4 transition-transform motion-reduce:transition-none ${showMore ? "rotate-180" : ""}`}
              />
              {fmt(copy.moreAgents, { count: others.length })}
            </Button>
            {showMore ? (
              <div className="pb-2" id={moreId}>
                <div className="relative">
                  <Search
                    aria-hidden="true"
                    className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-3 size-4 text-muted-foreground"
                  />
                  <Input
                    aria-label={copy.searchAgents}
                    className="min-h-11 pl-9 sm:min-h-9"
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={copy.searchAgents}
                    type="search"
                    value={query}
                  />
                </div>
                {found.length > 0 ? (
                  <ul className="mt-2 max-h-96 divide-y overflow-y-auto pr-1">{found.map(row)}</ul>
                ) : (
                  <p className="py-3 text-muted-foreground text-sm">
                    {fmt(copy.noMatch, { query: query.trim() })}
                  </p>
                )}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}

/** The person's own computers with the agents on them, and how to connect one. */
export function ComputerAgentsSection({
  orpc,
  onConnected,
}: {
  orpc: BusabaseQueryUtils;
  onConnected: (slug: string) => void;
}) {
  const copy = agentComputerMessages[useCoreLocale()];
  const messages = useCoreI18n();
  const computers = useQuery(agentComputersQueryOptions(orpc));
  const [connecting, setConnecting] = useState(false);
  const [arrival, setArrival] = useState<{ id: string; arriving: boolean } | null>(null);
  const known = useRef<Set<string> | null>(null);
  const list = computers.data?.computers;

  // A computer that was not here before is the one they just connected.
  useEffect(() => {
    if (!list) return;
    const added = known.current && list.find((computer) => !known.current?.has(computer.id));
    known.current = new Set(list.map((computer) => computer.id));
    if (!added) return;
    setArrival({ id: added.id, arriving: true });
    setConnecting(false);
  }, [list]);

  // It is listed a few seconds before its line is up. Only then is it connected; one that does
  // not get there is offline, like any other.
  const arrived = list?.find((computer) => computer.id === arrival?.id);
  const arrivedOnline = arrived?.online ?? false;
  useEffect(() => {
    if (!arrival?.arriving) return;
    const settle = () => setArrival({ id: arrival.id, arriving: false });
    if (arrivedOnline) return settle();
    const timer = setTimeout(settle, ARRIVING_MS);
    return () => clearTimeout(timer);
  }, [arrival, arrivedOnline]);

  if (computers.isError && !computers.data)
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-lg border p-4 text-sm" role="alert">
        <p>{copy.loadFailed}</p>
        <Button
          className="min-h-11 sm:min-h-9"
          onClick={() => void computers.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          {messages.agents.queryRetry}
        </Button>
      </div>
    );
  if (!computers.data?.enabled || !list) return null;
  const command = computers.data.connectCommand;
  const guide = command && (list.length === 0 || connecting) ? command : null;
  return (
    <section aria-label={copy.title} className="space-y-3" data-testid="computer-agents">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 flex-1 basis-72">
          <h2 className="font-medium">{copy.title}</h2>
          <p className="mt-1 max-w-2xl text-muted-foreground text-sm">{copy.intro}</p>
        </div>
        {command && list.length > 0 && !connecting ? (
          <Button
            className="min-h-11 shrink-0 sm:min-h-9"
            onClick={() => {
              setArrival(null);
              setConnecting(true);
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            <Plus aria-hidden="true" className="size-4" />
            {copy.connectAnother}
          </Button>
        ) : null}
      </div>
      {arrived?.online ? (
        <p className="text-merged-strong text-sm dark:text-merged-soft" role="status">
          {fmt(copy.connected, { name: arrived.name })}
        </p>
      ) : null}
      {guide ? <ConnectGuide command={guide} /> : null}
      {list.map((computer) => (
        <ComputerPanel
          arriving={arrival?.id === computer.id && arrival.arriving && !computer.online}
          command={command}
          computer={computer}
          key={computer.id}
          onConnected={onConnected}
          orpc={orpc}
        />
      ))}
    </section>
  );
}
