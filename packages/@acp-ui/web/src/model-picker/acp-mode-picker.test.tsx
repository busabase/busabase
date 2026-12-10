import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AcpModePicker } from "./acp-mode-picker";

afterEach(cleanup);
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};

const modeOption = {
  currentValue: "default",
  options: [
    { value: "default", name: "Default", description: "Ask before changes" },
    { value: "full", name: "Full access", description: "Run supported tools" },
  ],
};

describe("shared mode picker", () => {
  it("retains confirmed mode and suppresses reselecting it until the host changes props", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <AcpModePicker
        modeOption={modeOption}
        label="Native mode"
        disabled={false}
        onChange={onChange}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Native mode" });
    expect(trigger).toHaveAttribute("title", "Ask before changes");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Default" }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    expect(screen.getByText("Run supported tools")).toBeVisible();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Full access" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith("full");
    expect(trigger.textContent).toContain("Default");
    rerender(
      <AcpModePicker
        modeOption={{ ...modeOption, currentValue: "full" }}
        label="Native mode"
        disabled={false}
        onChange={onChange}
      />,
    );
    expect(trigger.textContent).toContain("Full access");
  });

  it("disables a missing native mode instead of offering an empty menu", () => {
    render(
      <AcpModePicker
        modeOption={{ currentValue: "Permissions unavailable", options: [] }}
        label="Native mode"
        disabled={false}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Native mode" })).toBeDisabled();
  });
});
