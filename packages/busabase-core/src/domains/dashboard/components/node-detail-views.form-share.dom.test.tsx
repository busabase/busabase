// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ApiKeyPermissionLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { FormVO } from "busabase-contract/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { coreMessagesByLocale } from "../../../i18n/catalog";
import { getNodeDetail } from "../node-detail-registry";
import { useTopbarNodeActionsStore } from "../store/topbar-node-actions-store";
import { SubmitPermissionProvider } from "./split-submit-button";
import { TopbarNodeActionsSlot } from "./topbar";
import "./node-detail-views";
import { noTasksClient } from "../../tasks/utils/task-fixture";

vi.mock("wouter", () => ({
  useLocation: () => ["/form/feedback", vi.fn()],
  useSearch: () => "",
}));
vi.mock("qrcode", () => ({
  default: { toDataURL: vi.fn(async () => "data:image/png;base64,dGVzdA==") },
}));
vi.mock("./node-agent-prompts-button", () => ({
  NodeAgentPromptsButton: () => <button type="button">Agent prompts</button>,
}));
vi.mock("./node-pin-button", () => ({
  NodePinButton: () => <button type="button">Pin</button>,
  nodeSidePanelTabId: () => "form-preview:test",
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;
globalThis.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof globalThis.matchMedia;
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};

const FORM_NODE = {
  id: "nod_form_1",
  parentId: null,
  type: "form",
  slug: "feedback",
  name: "Customer Feedback",
  description: "",
  metadata: {},
  settings: {},
  explicitVisibility: null,
  icon: null,
  position: 0,
  createdAt: "2026-09-15T00:00:00.000Z",
  updatedAt: "2026-09-15T00:00:00.000Z",
  baseId: null,
  children: [],
} as const;

const BASE_FORM: FormVO = {
  id: "fom_1",
  nodeId: FORM_NODE.id,
  spaceId: "org_1",
  targetBaseId: "bas_1",
  name: "Customer Feedback",
  description: "",
  bindings: [{ inputName: "name", fieldSlug: "name", label: "Name", required: true }],
  boundFields: [{ slug: "name", name: "Name", type: "text", choices: [] }],
  page: {},
  share: { isPublic: false, anonymousSubmit: true },
  submissionCount: 0,
  status: "active",
  createdBy: "usr_1",
  createdAt: "2026-09-15T00:00:00.000Z",
  updatedAt: "2026-09-15T00:00:00.000Z",
};

function makeOrpc(viewerPermissionLevel: ApiKeyPermissionLevel) {
  let currentForm = { ...BASE_FORM, share: { ...BASE_FORM.share } };
  const updateFormMock = vi.fn(async (input: { share?: typeof currentForm.share }) => {
    if (input.share) {
      currentForm = { ...currentForm, share: input.share };
    }
    return currentForm;
  });
  let currentShare: {
    nodeId: string;
    scope: "none" | "public";
    capability: "read" | "submit";
    hasPassword: boolean;
    password: string | null;
    expiresAt: string | null;
    updatedAt: string;
  } | null = null;

  const noopMutation = () => ({ mutationOptions: () => ({ mutationFn: async () => ({}) }) });
  const setShareMock = vi.fn(
    async (input: { scope: "none" | "public"; capability?: "read" | "submit" }) => {
      currentShare = {
        nodeId: FORM_NODE.id,
        scope: input.scope,
        capability: input.capability ?? "submit",
        hasPassword: false,
        password: null,
        expiresAt: null,
        updatedAt: "2026-09-15T00:00:00.000Z",
      };
      return currentShare;
    },
  );
  const orpc = {
    tasks: noTasksClient,
    nodes: {
      get: {
        queryOptions: () => ({
          queryKey: ["nodes", "get", FORM_NODE.slug],
          queryFn: async () => ({
            type: "form",
            node: FORM_NODE,
            viewerPermissionLevel,
          }),
        }),
      },
      ancestors: {
        queryOptions: () => ({
          queryKey: ["nodes", "ancestors", FORM_NODE.id],
          queryFn: async () => ({ ancestorIds: [], ancestors: [] }),
        }),
      },
      list: { key: () => ["nodes", "list"] },
      listFavorites: { key: () => ["nodes", "listFavorites"] },
      subscription: {
        get: {
          queryOptions: () => ({
            queryKey: ["nodes", "subscription", FORM_NODE.id],
            queryFn: async () => ({ state: "not_subscribed" }),
          }),
        },
        set: noopMutation(),
      },
      share: {
        get: {
          queryOptions: () => ({
            queryKey: ["nodes", "share", "get", FORM_NODE.id],
            queryFn: async () => currentShare,
          }),
        },
        list: {
          key: () => ["nodes", "share", "list"],
          queryOptions: () => ({
            queryKey: ["nodes", "share", "list"],
            queryFn: async () => [],
          }),
        },
        set: {
          mutationOptions: () => ({
            mutationFn: setShareMock,
          }),
        },
      },
    },
    forms: {
      getByNode: {
        key: () => ["forms", "getByNode"],
        queryOptions: () => ({
          queryKey: ["forms", "getByNode", FORM_NODE.slug],
          queryFn: async () => currentForm,
        }),
      },
      update: {
        mutationOptions: () => ({
          mutationFn: updateFormMock,
        }),
      },
      submit: noopMutation(),
    },
    embedLinks: {
      list: {
        key: () => ["embedLinks", "list"],
        queryOptions: () => ({
          queryKey: ["embedLinks", "list"],
          queryFn: async () => [],
        }),
      },
    },
    assets: {
      createUploadUrl: noopMutation(),
      confirm: noopMutation(),
      createMultipartUpload: noopMutation(),
      signMultipartParts: noopMutation(),
      completeMultipartUpload: noopMutation(),
      abortMultipartUpload: noopMutation(),
    },
  } as unknown as BusabaseQueryUtils;
  return { orpc, mocks: { updateFormMock, setShareMock } };
}

function renderFormView(workspaceLevel: ApiKeyPermissionLevel, nodeLevel: ApiKeyPermissionLevel) {
  const FormDetail = getNodeDetail("form");
  if (!FormDetail) throw new Error("Expected form detail renderer");
  const { orpc, mocks } = makeOrpc(nodeLevel);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CoreI18nProvider locale="en">
        <SubmitPermissionProvider permissionLevel={workspaceLevel}>
          <TopbarNodeActionsSlot />
          <FormDetail orpc={orpc} slug={FORM_NODE.slug} />
        </SubmitPermissionProvider>
      </CoreI18nProvider>
    </QueryClientProvider>,
  );
  return { ...view, orpc, mocks };
}

beforeEach(() => {
  useTopbarNodeActionsStore.getState().setActions(null);
  useTopbarNodeActionsStore.getState().setReadActions(null);
});

afterEach(cleanup);

describe("FormNodeDetailView share permission", () => {
  it("allows a workspace write member with node manage access to open NodeShareDialog and see Settings", async () => {
    const messages = coreMessagesByLocale.en;
    const { mocks } = renderFormView("write", "manage");

    const shareButton = await screen.findByRole("button", { name: messages.share.title });
    expect(screen.getByRole("tab", { name: messages.form.tabSettings })).toBeTruthy();

    fireEvent.click(shareButton);

    await waitFor(() => expect(screen.getByTestId("node-share-dialog")).toBeTruthy());
    const shareSwitch = await waitFor(() => {
      const el = document.getElementById("node-share-public");
      if (!el) throw new Error("waiting for #node-share-public");
      return el;
    });
    expect(shareSwitch.getAttribute("data-state")).toBe("unchecked");
    expect(screen.queryByTestId("node-share-public-url")).toBeNull();
    expect(mocks.updateFormMock).not.toHaveBeenCalled();
    expect(mocks.setShareMock).not.toHaveBeenCalled();

    fireEvent.click(shareSwitch);
    await waitFor(() => expect(screen.getByTestId("node-share-public-url")).toBeTruthy());
  });

  it("hides FormShareButton and Form Settings when the member only has node write access", async () => {
    const messages = coreMessagesByLocale.en;
    renderFormView("write", "write");

    await screen.findByRole("tab", { name: messages.form.tabForm });
    expect(screen.queryByRole("button", { name: messages.share.title })).toBeNull();
    expect(screen.queryByRole("tab", { name: messages.form.tabSettings })).toBeNull();
  });
});
