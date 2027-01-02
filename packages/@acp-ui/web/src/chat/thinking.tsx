"use client";

import { Reasoning, ReasoningContent, ReasoningTrigger } from "kui/ai-elements/reasoning";
import { cn } from "kui/utils";
import { useChatUi } from "./labels";
import { WorkPulseText } from "./work-pulse";

export interface ChatThinkingLabels {
  /** While the agent is still thinking. */
  thinking: string;
  /** Afterwards, when nobody measured how long it took (a restored chat). */
  brief: string;
  duration: (seconds: number) => string;
}

/**
 * The agent's thoughts: open while they stream in, then folded to one quiet
 * line the reader can open again.
 */
export function ChatThinking({
  children,
  streaming = false,
  labels: supplied,
  className,
  "data-testid": testId = "chat-thinking",
}: {
  children: string;
  streaming?: boolean;
  /** Overrides the words from `ChatUiProvider`. */
  labels?: ChatThinkingLabels;
  className?: string;
  "data-testid"?: string;
}) {
  const { labels: shared } = useChatUi();
  const labels = supplied ?? shared.thinking;
  return (
    <Reasoning
      isStreaming={streaming}
      className={cn("my-1 mb-1 min-w-0", className)}
      data-testid={testId}
    >
      <ReasoningTrigger
        className="w-fit max-w-full rounded-md px-1 py-1"
        getThinkingMessage={(isStreaming, duration) =>
          isStreaming || duration === 0 ? (
            <WorkPulseText>{labels.thinking}</WorkPulseText>
          ) : duration === undefined ? (
            labels.brief
          ) : (
            labels.duration(duration)
          )
        }
      />
      <ReasoningContent className="mt-1 border-l border-border/70 pl-3">
        {children}
      </ReasoningContent>
    </Reasoning>
  );
}
