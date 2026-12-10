import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AcpModelPicker } from "./acp-model-picker";

const model = {
  id: "native-model",
  name: "Model",
  currentValue: "native-a",
  options: [
    { value: "native-a", name: "Native A", contextWindowTokens: 1_050_000, maxOutputTokens: 64000 },
  ],
};

describe("shared model facts", () => {
  it("shows supplied capacity and output limits without deriving them from a model name", async () => {
    render(<AcpModelPicker modelOption={model} disabled={false} onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Model" })).toHaveAccessibleDescription(
      /Native A.*1.05M/,
    );
    await userEvent.click(screen.getByRole("button", { name: "Model" }));
    expect(screen.getByText("Context window: 1.05M tokens")).toBeVisible();
    expect(screen.getByText("64K max output")).toBeVisible();
  });

  it("preserves an unavailable confirmed model instead of choosing the first offered model", async () => {
    const onChange = vi.fn();
    render(
      <AcpModelPicker
        modelOption={{ ...model, currentValue: "legacy-native" }}
        disabled={false}
        onChange={onChange}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Model" });
    expect(trigger).toHaveTextContent("legacy-native");
    await userEvent.click(trigger);
    expect(screen.getByText("Context window not reported")).toBeVisible();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps actual zero usage and zero cost in the reported currency even without a model catalog", async () => {
    render(
      <AcpModelPicker
        modelOption={null}
        disabled={false}
        thinkingLabel="Thinking Level"
        onChange={vi.fn()}
        contextUsage={{ used: 0, size: 258000, cost: { amount: 0, currency: "EUR" } }}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Context" });
    expect(trigger).toHaveAccessibleDescription(/0 \/ 258K/);
    await userEvent.click(trigger);
    expect(screen.getByText("Last reported context: 0 / 258K tokens")).toBeVisible();
    expect(screen.getByText("Session cost: €0.00")).toBeVisible();
  });

  it("does not invent a numeric capacity for a familiar model identifier", async () => {
    render(
      <AcpModelPicker
        modelOption={{
          id: "model",
          name: "Model",
          currentValue: "gpt-6.1-sol",
          options: [{ value: "gpt-6.1-sol", name: "GPT 6.1 Sol" }],
        }}
        disabled={false}
        onChange={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Model" }));
    expect(screen.getByText("Context window not reported")).toBeVisible();
    expect(screen.queryByText(/258K|1M|1.05M/)).not.toBeInTheDocument();
  });

  it("retains the confirmed state while a host operation disables the trigger", () => {
    render(<AcpModelPicker modelOption={model} disabled onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Model" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Model" })).toHaveTextContent("Native A");
  });
});
