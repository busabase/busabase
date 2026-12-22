"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { TemplateCardVO } from "busabase-contract/domains/templates/types";
import { Button } from "kui/button";
import { Input } from "kui/input";
import { ExternalLink, RefreshCw } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { fmt, useCoreI18n } from "../../../i18n";
import type { AgentIntegrationTarget } from "../../dashboard/components/agent-install-panel";
import { PaginationNav } from "../../dashboard/components/pagination-nav";
import { paginateTemplates } from "../utils/pagination";
import { filterTemplates } from "../utils/search";
import { TemplateCatalogAgentPrompt } from "./template-catalog-agent-prompt";
import { TemplateGrid } from "./template-grid";

interface TemplatesListViewProps {
  orpc: BusabaseQueryUtils;
  onOpenTemplate: (template: TemplateCardVO) => void;
  /**
   * False for a member: the cards still render, the buttons explain instead of
   * disappearing. A door that is simply missing reads as a broken page; a door
   * that says who can open it reads as a rule.
   */
  canInstall: boolean;
  /**
   * The search box and the page, owned by the caller. Opening a template
   * unmounts this view; `TemplateCenter` stays mounted across the gallery and
   * detail routes, so holding them there means Back returns to the page the
   * user left — not to page 1 with the search cleared.
   */
  search: string;
  onSearchChange: (search: string) => void;
  page: number;
  onPageChange: (page: number) => void;
  /** Where the "let my agent pick one" prompt points the agent; see `TemplateCatalogAgentPrompt`. */
  agentIntegration?: AgentIntegrationTarget;
}

/**
 * The Template Center: what you can install, before you have to know a URL.
 *
 * Everything here comes from a catalog built out of a skills repository, so the
 * gallery and `npx skills add` show the same set — a template visible in one and
 * not the other is a bug users experience as "the docs lied".
 */
export function TemplatesListView({
  orpc,
  onOpenTemplate,
  canInstall,
  search,
  onSearchChange,
  page,
  onPageChange,
  agentIntegration,
}: TemplatesListViewProps) {
  const messages = useCoreI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  /**
   * The refresh button has to reach past the SERVER's hour-long cache, not just
   * react-query's. Refetching the default query would re-ask for the same
   * cached answer, so the first click switches the input — and therefore the
   * query key — to `{ refresh: true }`; later clicks refetch that key, which
   * still carries the flag. A button that visibly spins and changes nothing is
   * worse than no button.
   */
  const [bypassServerCache, setBypassServerCache] = useState(false);
  const catalog = useQuery(
    orpc.templates.list.queryOptions({ input: bypassServerCache ? { refresh: true } : {} }),
  );

  const refresh = () => {
    if (bypassServerCache) void catalog.refetch();
    else setBypassServerCache(true);
  };

  const filtered = useMemo(
    () => filterTemplates(catalog.data?.templates ?? [], search),
    [catalog.data, search],
  );

  // `paginateTemplates` clamps, so a page left over from a longer list (the
  // catalog refreshed smaller) lands on the last page that exists.
  const current = paginateTemplates(filtered, page);

  const changePage = (nextPage: number) => {
    onPageChange(nextPage);
    // The grid is taller than the viewport: without this the new page opens
    // scrolled to where the controls were — its bottom.
    scrollRef.current?.scrollTo({ top: 0 });
  };

  return (
    // The page owns its own scrolling, the way Inbox and the review pages do: a
    // full-height column whose inner region scrolls.
    //
    // `h-full` is the load-bearing class, not `flex-1`. The host slot
    // (`data-dashboard-active-view`) is a plain block box with a definite
    // height and `overflow-hidden` — it is NOT a flex container — so a child's
    // `flex-1` is inert and its height resolves to `auto`. The column then
    // grows to its content, the inner `overflow-y-auto` never has anything to
    // overflow, and the page is simply clipped: no scrollbar, bottom
    // unreachable. `h-full` adopts the slot's height, which is what gives the
    // inner region a bound to scroll within.
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto" ref={scrollRef}>
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6">
          <div className="flex flex-col gap-1">
            <h1 className="font-serif text-2xl">{messages.templates.title}</h1>
            <p className="text-muted-foreground text-sm">{messages.templates.overview}</p>
          </div>

          <div className="flex items-center gap-2">
            <Input
              value={search}
              onChange={(event) => {
                onSearchChange(event.target.value);
                // A new search is a new list; its first page is where the best matches are.
                onPageChange(1);
              }}
              placeholder={messages.templates.search}
              className="max-w-xs"
            />
            <Button
              aria-label={messages.templates.refresh}
              title={messages.templates.refresh}
              variant="ghost"
              size="sm"
              onClick={refresh}
              disabled={catalog.isFetching}
            >
              <RefreshCw className={catalog.isFetching ? "size-4 animate-spin" : "size-4"} />
            </Button>
            {catalog.data?.repo ? (
              <TemplateCatalogAgentPrompt
                catalog={{ repo: catalog.data.repo, ref: catalog.data.ref }}
                agentIntegration={agentIntegration}
              />
            ) : null}
            {catalog.data?.repo ? (
              <a
                href={`https://github.com/${catalog.data.repo}`}
                target="_blank"
                rel="noreferrer"
                className="ml-auto flex items-center gap-1 text-muted-foreground text-xs hover:text-foreground"
              >
                {catalog.data.repo}
                <ExternalLink className="size-3" />
              </a>
            ) : null}
          </div>

          {!canInstall ? (
            <p className="rounded-md border border-border bg-muted/40 p-3 text-muted-foreground text-xs">
              {messages.templates.browseOnly}
            </p>
          ) : null}

          <TemplateGrid
            emptyLabel={
              search
                ? fmt(messages.templates.searchEmpty, { search })
                : messages.templates.catalogEmpty
            }
            error={catalog.data?.error}
            isPending={catalog.isPending}
            onOpenTemplate={onOpenTemplate}
            templates={current.items}
          />

          {current.totalPages > 1 ? (
            <PaginationNav
              ariaLabel={messages.templates.paginationLabel}
              className="justify-center"
              onPageChange={changePage}
              page={current.page}
              totalPages={current.totalPages}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
