// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { FormVO } from "busabase-contract/types";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardDocumentTitleInput } from "../helpers/document-title";
import { resolveDashboardDocumentTitle } from "../helpers/document-title";
import { useDashboardDocumentTitle } from "./use-dashboard-document-title";

const setup = (read = vi.fn(async (nodeId: string) => ({ name: nodeId }))) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const orpc = {
    forms: {
      getByNode: {
        queryOptions: ({ input }: { input: { nodeId: string } }) => ({
          queryKey: ["forms", input.nodeId],
          queryFn: () => read(input.nodeId),
        }),
      },
    },
  } as unknown as BusabaseQueryUtils;
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, orpc, read, wrapper };
};

beforeEach(() => {
  document.title = "Dashboard | busabase";
  const appName = document.createElement("meta");
  appName.name = "application-name";
  appName.content = "busabase";
  document.head.append(appName);
});

afterEach(() => {
  cleanup();
  document.querySelector('meta[name="application-name"]')?.remove();
  document.querySelector('meta[property="og:site_name"]')?.remove();
});

describe("main-route document title", () => {
  it.each(["public-registration", "private-registration"])(
    "uses a member's node name and host suffix on %s without reading the Form name",
    (formNodeId) => {
      document.title = "Public workshop | December";
      const { orpc, read, wrapper } = setup();
      renderHook(
        () =>
          useDashboardDocumentTitle({
            formNodeId,
            isLoading: false,
            isPublicViewer: false,
            orpc,
            pageTitle: "Internal registration | Operations",
          }),
        { wrapper },
      );

      expect(document.title).toBe("Internal registration | Operations | busabase");
      expect(read).not.toHaveBeenCalled();
    },
  );

  it("switches between public Form and member node titles when the viewer changes", async () => {
    document.title = "Public workshop | December";
    const { orpc, read, wrapper } = setup(
      vi.fn(async () => ({ name: "Public workshop | December" })),
    );
    const { rerender } = renderHook(
      ({ isPublicViewer }) =>
        useDashboardDocumentTitle({
          formNodeId: "registration",
          isLoading: false,
          isPublicViewer,
          orpc,
          pageTitle: "Internal registration",
        }),
      { initialProps: { isPublicViewer: false }, wrapper },
    );
    expect(document.title).toBe("Internal registration | busabase");
    expect(read).not.toHaveBeenCalled();

    rerender({ isPublicViewer: true });
    await waitFor(() => expect(document.title).toBe("Public workshop | December"));
    rerender({ isPublicViewer: false });
    expect(document.title).toBe("Internal registration | busabase");
  });

  it("uses the anonymous Form name while its node metadata remains unavailable", async () => {
    const { orpc, wrapper } = setup(vi.fn(async () => ({ name: "活动报名表" })));
    renderHook(
      () =>
        useDashboardDocumentTitle({
          formNodeId: "public-registration",
          isLoading: true,
          isPublicViewer: true,
          orpc,
          pageTitle: "Dashboard",
        }),
      { wrapper },
    );
    await waitFor(() => expect(document.title).toBe("活动报名表"));
  });

  it("waits for Form data instead of briefly showing its different node name", async () => {
    let resolveForm!: (form: { name: string }) => void;
    const pending = new Promise<{ name: string }>((resolve) => {
      resolveForm = resolve;
    });
    const { orpc, wrapper } = setup(vi.fn(() => pending));
    renderHook(
      () =>
        useDashboardDocumentTitle({
          formNodeId: "registration",
          isLoading: false,
          isPublicViewer: true,
          orpc,
          pageTitle: "Internal registration node",
        }),
      { wrapper },
    );
    expect(document.title).toBe("Dashboard | busabase");
    await act(async () => resolveForm({ name: "Public registration title" }));
    await waitFor(() => expect(document.title).toBe("Public registration title"));
  });

  it("keeps an authored pipe in full and restores the host suffix on another node", async () => {
    document.title = "Workshop | December";
    const { orpc, wrapper } = setup(vi.fn(async () => ({ name: "Workshop | December" })));
    const { rerender } = renderHook(
      ({ formNodeId, pageTitle }) =>
        useDashboardDocumentTitle({
          formNodeId,
          isLoading: false,
          isPublicViewer: true,
          orpc,
          pageTitle,
        }),
      {
        initialProps: { formNodeId: "registration" as string | null, pageTitle: "Internal name" },
        wrapper,
      },
    );
    await waitFor(() => expect(document.title).toBe("Workshop | December"));
    rerender({ formNodeId: null, pageTitle: "Project notes" });
    expect(document.title).toBe("Project notes | busabase");
  });

  it("does not interpret a server Form title as a suffix when the host has no identity metadata", async () => {
    document.querySelector('meta[name="application-name"]')?.remove();
    document.title = "Workshop | December";
    const { orpc, wrapper } = setup(vi.fn(async () => ({ name: "Workshop | December" })));
    const { rerender } = renderHook(
      ({ formNodeId, pageTitle }) =>
        useDashboardDocumentTitle({
          formNodeId,
          isLoading: false,
          isPublicViewer: true,
          orpc,
          pageTitle,
        }),
      {
        initialProps: { formNodeId: "registration" as string | null, pageTitle: "Internal name" },
        wrapper,
      },
    );
    await waitFor(() => expect(document.title).toBe("Workshop | December"));
    rerender({ formNodeId: null, pageTitle: "Project notes" });
    expect(document.title).toBe("Project notes");
  });

  it("keeps the template's site identity when the application display name differs", async () => {
    document.title = "Workshop | December";
    const siteName = document.createElement("meta");
    siteName.setAttribute("property", "og:site_name");
    siteName.content = "OEM Workbench";
    document.head.append(siteName);
    const { orpc, wrapper } = setup(vi.fn(async () => ({ name: "Workshop | December" })));
    const { rerender } = renderHook(
      ({ formNodeId, pageTitle }) =>
        useDashboardDocumentTitle({
          formNodeId,
          isLoading: false,
          isPublicViewer: true,
          orpc,
          pageTitle,
        }),
      {
        initialProps: { formNodeId: "registration" as string | null, pageTitle: "Internal name" },
        wrapper,
      },
    );
    await waitFor(() => expect(document.title).toBe("Workshop | December"));
    rerender({ formNodeId: null, pageTitle: "Project notes" });
    expect(document.title).toBe("Project notes | OEM Workbench");
  });

  it("updates after a persisted title refetch and follows a second main-route Form", async () => {
    const read = vi.fn(async (nodeId: string) => ({
      name: nodeId === "first" ? "First public title" : "Second public title",
    }));
    const { client, orpc, wrapper } = setup(read);
    const { rerender } = renderHook(
      ({ formNodeId }) =>
        useDashboardDocumentTitle({
          formNodeId,
          isLoading: true,
          isPublicViewer: true,
          orpc,
          pageTitle: "Dashboard",
        }),
      { initialProps: { formNodeId: "first" }, wrapper },
    );
    await waitFor(() => expect(document.title).toBe("First public title"));
    read.mockImplementation(async () => ({ name: "Edited public title" }));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["forms", "first"] });
    });
    await waitFor(() => expect(document.title).toBe("Edited public title"));
    read.mockImplementation(async () => ({ name: "Second public title" }));
    rerender({ formNodeId: "second" });
    await waitFor(() => expect(document.title).toBe("Second public title"));
  });

  it("ignores a Form fetched for a side panel while the main route shows a Doc", async () => {
    const { client, orpc, wrapper, read } = setup();
    const input: DashboardDocumentTitleInput = {
      fallbackTitle: "Dashboard",
      isBaseRoute: false,
      nodeName: "Project notes",
    };
    renderHook(
      () =>
        useDashboardDocumentTitle({
          formNodeId: null,
          isLoading: false,
          isPublicViewer: false,
          orpc,
          pageTitle: resolveDashboardDocumentTitle(input),
        }),
      { wrapper },
    );
    await act(async () => {
      client.setQueryData(["forms", "side-panel-form"], { name: "Side panel form" } as FormVO);
    });
    expect(document.title).toBe("Project notes | busabase");
    expect(read).not.toHaveBeenCalled();
  });
});
