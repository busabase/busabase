"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { matchAgentAddress, WORKSPACE_ADDRESSES } from "../../../agent-addresses";
import { isPromptPage } from "../page-prompts/catalog";
import { PageAgentPromptsButton } from "./page-agent-prompts-button";

/**
 * The agent button of whichever page the top bar belongs to, or nothing on a node's page, which
 * registers its own (`TopbarNodeActionsSlot`).
 */
export function TopbarPagePrompts({
  path,
  changeRequestTitle,
  orpc,
}: {
  /** The current path inside the space, without its search part. */
  path: string;
  changeRequestTitle?: string;
  orpc: BusabaseQueryUtils;
}) {
  const match = matchAgentAddress(WORKSPACE_ADDRESSES, path);
  const { taskId = "", assetId = "", personId = "" } = match?.params ?? {};
  // `enabled: false`: the page below loads these. This only reads the title out of its answer.
  const task = useQuery({
    ...orpc.tasks.get.queryOptions({ input: { taskId } }),
    enabled: false,
  });
  const asset = useQuery({
    ...orpc.assets.get.queryOptions({ input: { assetId } }),
    enabled: false,
  });
  const person = useQuery({
    ...orpc.spaces.person.queryOptions({ input: { id: personId } }),
    enabled: false,
  });
  if (!match || !isPromptPage(match.address.id)) return null;
  const page = match.address.id;
  // "Set up an agent" is itself a page of things to hand to an agent.
  if (page === "agent" && !match.params.agentSlug) return null;
  const titles: Partial<Record<string, string>> = {
    "change-request": changeRequestTitle,
    task: task.data?.title,
    asset: asset.data?.asset.name,
    person: person.data?.name ?? undefined,
  };
  return (
    <PageAgentPromptsButton key={path} orpc={orpc} page={page} path={path} title={titles[page]} />
  );
}
