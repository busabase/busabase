import type { AcpInputBlock } from "@acp-ui/core/reduce";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AcpInputView } from "./input-view";

afterEach(cleanup);

const block: AcpInputBlock = {
  id: "native-form",
  kind: "input_request",
  message: "Host question",
  resolution: "pending",
  requestedSchema: {
    type: "object",
    properties: {
      password: { type: "string", title: "Password", _meta: { provider: { isSecret: true } } },
    },
  },
};

describe("shared native form bindings", () => {
  it("keeps secret answers in password fields and clears them only on an explicit host reset", () => {
    const onAnswer = vi.fn();
    const { rerender } = render(<AcpInputView block={block} resetKey={0} onAnswer={onAnswer} />);
    const input = screen.getByLabelText("Password") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.autocomplete).toBe("new-password");
    fireEvent.change(input, { target: { value: "volatile-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(onAnswer).toHaveBeenCalledWith({
      action: "accept",
      content: { password: "volatile-secret" },
    });
    rerender(<AcpInputView block={block} resetKey={0} onAnswer={onAnswer} disabled />);
    expect(input.value).toBe("volatile-secret");
    expect(input.disabled).toBe(true);
    rerender(<AcpInputView block={block} resetKey={1} onAnswer={onAnswer} disabled />);
    expect(input.value).toBe("");
    expect(document.body.textContent).not.toContain("volatile-secret");
  });

  it("tells a screen reader which answers are required, as the star tells everyone else", () => {
    const requestedSchema = {
      type: "object",
      required: ["scope", "notes"],
      properties: {
        scope: { type: "string", title: "Scope", enum: ["All", "Some"] },
        notes: { type: "string", title: "Notes" },
        extra: { type: "string", title: "Extra" },
      },
    };
    render(<AcpInputView block={{ ...block, requestedSchema }} onAnswer={vi.fn()} />);
    expect(screen.getByRole("radiogroup", { name: "Scope" })).toBeRequired();
    expect(screen.getByLabelText("Notes")).toBeRequired();
    expect(screen.getByLabelText("Extra")).not.toBeRequired();
  });

  it("redacts private values in resolved recap instead of exposing restored answers", () => {
    render(
      <AcpInputView
        block={{
          ...block,
          resolution: { action: "accept", content: { password: "must-not-display" } },
        }}
      />,
    );
    expect(screen.getByText("Private value")).toBeVisible();
    expect(document.body.textContent).not.toContain("must-not-display");
  });
});
