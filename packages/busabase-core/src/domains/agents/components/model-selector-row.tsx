"use client";

import type { AcpUsage } from "@acp-ui/core/reduce";
import { AcpModelPicker, type AcpModelPickerLabels } from "@acp-ui/web/model-picker";
import type {
  AgentSessionConfigSelectVO,
  AgentSessionModelOptionVO,
} from "busabase-contract/domains/agents/types";
import { fmt, useCoreI18n } from "../../../i18n";
import { ModelProviderIcon } from "./model-provider-icons";

/** Busabase owns confirmed session state; shared UI owns selection and disclosure. */
export function ModelSelectorRow(props: {
  modelOption: AgentSessionModelOptionVO | null;
  thinkingOption?: AgentSessionConfigSelectVO | null;
  thinkingLabel?: string;
  disabled: boolean;
  error?: string | null;
  onChange: (value: string, thinkingValue?: string) => void;
  onThinkingChange?: (value: string) => void;
  contextUsage?: AcpUsage | null;
}) {
  const copy = useCoreI18n().agents.modelPicker;
  const labels: AcpModelPickerLabels = {
    model: copy.model,
    reasoning: copy.reasoning,
    context: copy.context,
    notReported: copy.notReported,
    contextValue: (value) => fmt(copy.contextValue, { value }),
    maxOutput: (value) => fmt(copy.maxOutput, { value }),
    contextTitle: (value) => fmt(copy.contextTitle, { value }),
    contextWindow: (value) => fmt(copy.contextWindow, { value }),
    reportedContext: (value) => fmt(copy.reportedContext, { value }),
    contextCapacity: (value) => fmt(copy.contextCapacity, { value }),
    contextUnreported: copy.contextUnreported,
    sessionCost: (value) => fmt(copy.sessionCost, { value }),
    summary: (model, reasoning, context) =>
      reasoning
        ? fmt(copy.summaryWithReasoning, { model, reasoning, context })
        : fmt(copy.summary, { model, context }),
  };
  return (
    <AcpModelPicker
      {...props}
      labels={labels}
      renderModelIcon={(icon) => <ModelProviderIcon {...icon} />}
    />
  );
}
