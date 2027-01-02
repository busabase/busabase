"use client";

import { hasActiveToolCall, summarizeToolRun } from "@acp-ui/core/group";
import type { AcpToolCallBlock } from "@acp-ui/core/reduce";
import type { ToolPart } from "kui/ai-elements/tool";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "kui/collapsible";
import type { ReactNode } from "react";
import {
  type ChatToolRunLabels,
  ChatToolRunRow,
  DEFAULT_CHAT_TOOL_RUN_LABELS,
  formatToolRunTitle,
} from "../chat/tool-row";
import type { AcpResourceLabels, AcpResourceResolver } from "./resource-view";
import { AcpToolCallView, type AcpToolDetailLabels } from "./tool-call-view";
import { parentToolCallId } from "./tool-parent";

/** Wording of a run's summary; English by default (see {@link ChatToolRunLabels}). */
export interface AcpToolRunLabels extends ChatToolRunLabels {
  subtasks?: (count: number) => string;
}

export interface AcpToolRunViewProps {
  blocks: AcpToolCallBlock[];
  detailLabels?: Partial<AcpToolDetailLabels>;
  labels?: AcpToolRunLabels;
  statusLabels?: Partial<Record<ToolPart["state"], string>>;
  outcomeLabels?: { cancelled?: string; interrupted?: string };
  resolveResource?: AcpResourceResolver;
  resourceLabels?: Partial<AcpResourceLabels>;
}

/**
 * Two or more consecutive tool calls, collapsed into one row — buda's "Worked
 * for Ns" pattern. A single tool call never reaches this component; the
 * transcript renders it as itself (see `groupConsecutiveToolCalls`).
 */
export function AcpToolRunView({
  blocks,
  labels = DEFAULT_CHAT_TOOL_RUN_LABELS,
  statusLabels,
  detailLabels,
  outcomeLabels,
  resolveResource,
  resourceLabels,
}: AcpToolRunViewProps) {
  const isRunning = hasActiveToolCall(blocks);
  const byId = new Map(blocks.map((block) => [block.id, block]));
  const rendered = new Set<string>();
  const renderTool = (block: AcpToolCallBlock): ReactNode => {
    if (rendered.has(block.id)) return null;
    rendered.add(block.id);
    const children = blocks.filter(
      (candidate) => parentToolCallId(candidate) === block.id && !rendered.has(candidate.id),
    );
    return (
      <div key={block.id} data-tool-call-id={block.id}>
        <AcpToolCallView
          block={block}
          statusLabels={statusLabels}
          detailLabels={detailLabels}
          outcomeLabels={outcomeLabels}
          resolveResource={resolveResource}
          resourceLabels={resourceLabels}
        />
        {children.length ? (
          <Collapsible
            defaultOpen={isRunning}
            className="ml-3 border-l pl-3"
            data-testid="acp-subtasks"
            data-parent-tool-call-id={block.id}
          >
            <CollapsibleTrigger className="py-1 text-muted-foreground text-xs">
              {labels.subtasks?.(children.length) ?? `${children.length} subtask tools`}
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-1">
              {children.map(renderTool)}
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </div>
    );
  };
  const tree = blocks
    .filter((block) => {
      const parent = parentToolCallId(block);
      return !parent || !byId.has(parent);
    })
    .map(renderTool);
  // Malformed parent cycles must not hide tool calls.
  tree.push(...blocks.filter((block) => !rendered.has(block.id)).map(renderTool));

  return (
    <ChatToolRunRow
      testId="acp-tool-run"
      title={formatToolRunTitle(summarizeToolRun(blocks), labels)}
      running={isRunning}
    >
      {tree}
    </ChatToolRunRow>
  );
}
