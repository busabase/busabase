"use client";

import { AcpModePicker } from "@acp-ui/web/model-picker";
import type { AgentSessionModeOptionVO } from "busabase-contract/domains/agents/types";

/** Show the agent's actual mode names; modes are not universally permission policies. */
export function ModeSelectorRow({
  modeOption,
  modeLabel,
  disabled,
  error,
  onChange,
}: {
  modeOption: AgentSessionModeOptionVO;
  modeLabel: string;
  disabled: boolean;
  error?: string | null;
  onChange: (value: string) => void;
}) {
  const label = modeOption.source === "legacy" ? modeLabel : modeOption.name;
  return (
    <AcpModePicker
      modeOption={modeOption}
      label={label}
      disabled={disabled}
      error={error}
      onChange={onChange}
    />
  );
}
