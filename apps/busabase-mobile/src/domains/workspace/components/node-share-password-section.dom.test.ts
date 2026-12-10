// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { en } from "~/i18n/en";
import { NodeSharePasswordSection } from "./NodeSharePasswordSection";

const { copyToClipboard, getRandomValues } = vi.hoisted(() => ({
  copyToClipboard: vi.fn<(text: string) => Promise<boolean>>(),
  // A fixed draw, so the generated code is known: 482913.
  getRandomValues: vi.fn(<T extends Uint32Array>(array: T): T => {
    array[0] = 482913;
    return array;
  }),
}));

// Same RN Web harness as acp-fidelity.dom.test.ts: RN Web's peers must share
// the renderer's React instance.
vi.mock("react", async () => {
  const { createRequire } = await import("node:module");
  const fromWeb = createRequire(createRequire(import.meta.url).resolve("react-native-web"));
  return vi.importActual(fromWeb.resolve("react"));
});
vi.mock("react-dom/client", async () => {
  const { createRequire } = await import("node:module");
  const fromWeb = createRequire(createRequire(import.meta.url).resolve("react-native-web"));
  return vi.importActual(fromWeb.resolve("react-dom/client"));
});
vi.mock("react-native", async () => vi.importActual("react-native-web"));
vi.mock("expo-haptics", () => ({
  impactAsync: vi.fn(),
  notificationAsync: vi.fn(),
  ImpactFeedbackStyle: { Light: "light" },
  NotificationFeedbackType: { Warning: "warning" },
}));
vi.mock("expo-crypto", () => ({ getRandomValues }));
vi.mock("lucide-react-native", () => ({ Check: () => null, Copy: () => null }));
vi.mock("~/lib/clipboard", () => ({ copyToClipboard }));
// The barrel also re-exports the bottom sheet (safe-area context); only the
// action row is used here.
vi.mock("~/components/native-screen", async () =>
  vi.importActual("~/components/native-screen-states"),
);
vi.mock("~/i18n", () => ({
  useI18n: () => ({ t: en }),
  fmt: (text: string, values: Record<string, unknown>) =>
    text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? "")),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const URL = "https://busabase.test/dashboard/space-1/doc/launch-plan";

interface Props {
  share: { hasPassword: boolean; password: string | null };
  publicUrl?: string | null;
  busy?: boolean;
}

const roots: Root[] = [];
const containers: HTMLElement[] = [];

function mount(initial: Props) {
  const onSetPassword = vi.fn<(password: string | null, onSaved?: () => void) => void>();
  const container = document.createElement("div");
  document.body.append(container);
  containers.push(container);
  const root = createRoot(container);
  roots.push(root);
  const render = (props: Props) =>
    act(() =>
      root.render(
        createElement(NodeSharePasswordSection, {
          publicUrl: URL,
          busy: false,
          ...props,
          onSetPassword,
        }),
      ),
    );
  render(initial);
  const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const press = (id: string) => {
    const element = byTestId(id);
    expect(element, id).not.toBeNull();
    act(() => element?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  };
  const toggle = () => {
    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="node-share-password-switch"] input[role="switch"]',
    );
    expect(input).not.toBeNull();
    act(() => input?.click());
  };
  const type = (value: string) => {
    const input = byTestId("node-share-password-input") as HTMLInputElement | null;
    expect(input).not.toBeNull();
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setValue?.call(input, value);
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const isDisabled = (id: string) => byTestId(id)?.getAttribute("aria-disabled") === "true";
  return { container, onSetPassword, render, byTestId, press, toggle, type, isDisabled };
}

afterEach(() => {
  act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  for (const container of containers.splice(0)) container.remove();
  vi.clearAllMocks();
});

describe("NodeSharePasswordSection", () => {
  it("turns protection on by generating a six-digit code through expo-crypto", () => {
    const view = mount({ share: { hasPassword: false, password: null } });
    expect(view.byTestId("node-share-password-value")).toBeNull();

    view.toggle();

    expect(getRandomValues).toHaveBeenCalled();
    expect(view.onSetPassword).toHaveBeenCalledWith("482913");
  });

  it("turns protection off by clearing the password", () => {
    const view = mount({ share: { hasPassword: true, password: "482913" } });
    view.toggle();
    expect(view.onSetPassword).toHaveBeenCalledWith(null);
  });

  it("shows the code and copies the link and the code as two labelled lines", async () => {
    copyToClipboard.mockResolvedValue(true);
    const view = mount({ share: { hasPassword: true, password: "482913" } });
    expect(view.byTestId("node-share-password-value")?.textContent).toBe("482913");

    await act(async () => {
      view
        .byTestId("node-share-copy-link-and-password")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(copyToClipboard).toHaveBeenCalledWith(`Link: ${URL}\nPassword: 482913`);
    expect(view.byTestId("node-share-copy-link-and-password")?.textContent).toContain(
      en.share.linkAndPasswordCopied,
    );

    // A new code is not the one that was copied: the button stops vouching.
    view.render({ share: { hasPassword: true, password: "731005" } });
    expect(view.byTestId("node-share-copy-link-and-password")?.textContent).toContain(
      en.share.copyLinkAndPassword,
    );
  });

  it("never claims Copied when the clipboard write failed, and says what to do instead", async () => {
    copyToClipboard.mockResolvedValue(false);
    const view = mount({ share: { hasPassword: true, password: "482913" } });

    await act(async () => {
      view
        .byTestId("node-share-copy-link-and-password")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(view.byTestId("node-share-copy-link-and-password")?.textContent).toContain(
      en.share.copyLinkAndPassword,
    );
    expect(view.container.textContent).toContain(en.share.copyLinkAndPasswordUnavailable);
  });

  it("hides the copy button when there is no link to copy", () => {
    const view = mount({ share: { hasPassword: true, password: "482913" }, publicUrl: null });
    expect(view.byTestId("node-share-password-value")).not.toBeNull();
    expect(view.byTestId("node-share-copy-link-and-password")).toBeNull();
  });

  it("edits the code in place: prefilled, 4–64 characters, closed only once saved", () => {
    const view = mount({ share: { hasPassword: true, password: "482913" } });
    view.press("node-share-password-edit");
    expect((view.byTestId("node-share-password-input") as HTMLInputElement).value).toBe("482913");

    view.type("123");
    expect(view.isDisabled("node-share-password-save")).toBe(true);
    view.type("x".repeat(65));
    expect(view.isDisabled("node-share-password-save")).toBe(true);

    view.type("blue-harbor");
    expect(view.isDisabled("node-share-password-save")).toBe(false);
    view.press("node-share-password-save");
    expect(view.onSetPassword).toHaveBeenCalledWith("blue-harbor", expect.any(Function));
    // Not saved yet (the request may still be rejected): the editor stays open.
    expect(view.byTestId("node-share-password-input")).not.toBeNull();

    const onSaved = view.onSetPassword.mock.calls[0]?.[1];
    act(() => onSaved?.());
    view.render({ share: { hasPassword: true, password: "blue-harbor" } });
    expect(view.byTestId("node-share-password-input")).toBeNull();
    expect(view.byTestId("node-share-password-value")?.textContent).toBe("blue-harbor");
  });

  it("discards the draft on Cancel", () => {
    const view = mount({ share: { hasPassword: true, password: "482913" } });
    view.press("node-share-password-edit");
    view.type("something-else");
    view.press("node-share-password-cancel");

    expect(view.onSetPassword).not.toHaveBeenCalled();
    expect(view.byTestId("node-share-password-value")?.textContent).toBe("482913");
    view.press("node-share-password-edit");
    expect((view.byTestId("node-share-password-input") as HTMLInputElement).value).toBe("482913");
  });

  it("explains a hash-only lock and offers Change with an empty box", () => {
    const view = mount({ share: { hasPassword: true, password: null } });
    expect(view.byTestId("node-share-password-legacy")?.textContent).toBe(en.share.passwordLegacy);
    expect(view.byTestId("node-share-password-value")).toBeNull();
    expect(view.byTestId("node-share-copy-link-and-password")).toBeNull();

    view.press("node-share-password-edit");
    expect((view.byTestId("node-share-password-input") as HTMLInputElement).value).toBe("");
  });

  it("locks the switch and the editor's actions while a write is in flight", () => {
    const view = mount({ share: { hasPassword: true, password: "482913" }, busy: true });
    expect(view.isDisabled("node-share-password-edit")).toBe(true);
    const input = view.container.querySelector<HTMLInputElement>(
      '[data-testid="node-share-password-switch"] input[role="switch"]',
    );
    expect(input?.disabled).toBe(true);
  });
});
