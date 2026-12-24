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

  it("keeps every model on one line and moves limits and levels out of the rows", async () => {
    const levels = {
      id: "reasoning",
      name: "Reasoning",
      currentValue: "medium",
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
      ],
    };
    render(
      <AcpModelPicker
        modelOption={{
          id: "model",
          name: "Model",
          currentValue: "sol",
          options: [
            {
              value: "sol",
              name: "Sol",
              detail: "1.0x",
              contextWindowTokens: 1_050_000,
              maxOutputTokens: 128_000,
              thinking: levels,
            },
            {
              value: "luna",
              name: "Luna",
              detail: "0.05x",
              badge: "Upgrade",
              maxOutputTokens: 64_000,
            },
          ],
        }}
        thinkingOption={levels}
        disabled={false}
        onChange={vi.fn()}
        onThinkingChange={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Model" }));
    // The header describes the current model, so its limits are read there once.
    expect(screen.getByText("Context window: 1.05M tokens")).toBeVisible();
    expect(screen.getByText("128K max output")).toBeVisible();
    // Rows carry name, badge and detail only; limits move to the hover hint.
    const sol = screen.getByRole("menuitem", { name: "Sol, Reasoning: Medium" });
    expect(sol).toHaveTextContent(/^Sol1\.0x$/);
    expect(sol).toHaveAttribute("title", "Sol · 1.05M context · 128K max output");
    const luna = screen.getByRole("menuitemradio", { name: /Luna/ });
    expect(luna).toHaveTextContent(/^LunaUpgrade0\.05x$/);
    expect(luna).toHaveAttribute("title", "Luna · 64K max output");
    expect(screen.queryByText("Reasoning: Medium")).toBeNull();
    expect(screen.queryByText("64K max output")).toBeNull();
    // Levels stay one step away, under their own heading.
    sol.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(await screen.findByRole("menuitemradio", { name: "Low" })).toBeVisible();
    expect(screen.getByText("Reasoning", { exact: true })).toBeVisible();
  });
});
