// @vitest-environment jsdom
import { ORPCError } from "@orpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { FormVO } from "busabase-contract/types";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { coreMessagesByLocale } from "../../../i18n/catalog";
import type { PreviewFullscreenState } from "../../dashboard/components/preview-fullscreen";
import { SubmitPermissionProvider } from "../../dashboard/components/split-submit-button";
import {
  type DashboardVisitorKind,
  DashboardVisitorProvider,
} from "../../dashboard/visitor-context";
import {
  FORM_SIGN_IN_REQUIRED_ERROR_CODE,
  FORM_SIGN_IN_REQUIRED_MESSAGE,
  FORM_SUBMISSION_LIMIT_REACHED_ERROR_CODE,
  FORM_SUBMISSION_LIMIT_REACHED_MESSAGE,
} from "../utils/submission-errors";
import { FormBrandingProvider } from "./form-branding";
import { FormDetailView } from "./form-detail-view";
import { PublicFormSessionProvider } from "./public-form-session";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

const customForm: FormVO = {
  id: "form-1",
  nodeId: "node-form-1",
  spaceId: "space-1",
  targetBaseId: "base-1",
  name: "Consultation request",
  description: "Collect the information an advisor needs.",
  bindings: [
    {
      inputName: "name",
      fieldSlug: "name",
      label: "Your name",
      required: true,
    },
  ],
  boundFields: [
    {
      slug: "name",
      name: "Name",
      type: "text",
      choices: [],
    },
  ],
  page: { code: "<main><input name='name' /></main>" },
  share: { isPublic: true, anonymousSubmit: true },
  submissionCount: 0,
  status: "active",
  createdBy: "actor-1",
  createdAt: "2026-09-15T00:00:00.000Z",
  updatedAt: "2026-09-15T00:00:00.000Z",
};

const generatedForm: FormVO = {
  ...customForm,
  id: "form-2",
  nodeId: "node-form-2",
  name: "Generated intake",
  page: {},
  share: { isPublic: false, anonymousSubmit: false },
};

const makeOrpc = (form: FormVO) => {
  const noopAssetMutation = {
    mutationOptions: () => ({ mutationFn: async () => ({}) }),
  };

  return {
    forms: {
      create: {
        mutationOptions: () => ({ mutationFn: async () => form }),
      },
      update: {
        mutationOptions: () => ({ mutationFn: async () => form }),
      },
      getByNode: {
        queryOptions: () => ({
          queryKey: ["forms", form.nodeId],
          queryFn: async () => form,
        }),
      },
      submit: {
        mutationOptions: () => ({
          mutationFn: async () => ({
            changeRequestId: "cr-1",
            status: "pending_review" as const,
          }),
        }),
      },
    },
    bases: {
      list: {
        queryOptions: () => ({ queryKey: ["bases"], queryFn: async () => [] }),
      },
    },
    nodes: {
      get: {
        queryOptions: () => ({
          queryKey: ["nodes", form.nodeId],
          queryFn: async () => null,
        }),
      },
    },
    assets: {
      abortMultipartUpload: noopAssetMutation,
      completeMultipartUpload: noopAssetMutation,
      confirm: noopAssetMutation,
      createMultipartUpload: noopAssetMutation,
      createUploadUrl: noopAssetMutation,
      signMultipartParts: noopAssetMutation,
    },
  } as unknown as BusabaseQueryUtils;
};

function Providers({
  children,
  anonymous = false,
  permissionLevel = "manage",
  visitorKind,
  signedIn = false,
  onSignIn,
}: {
  children: ReactNode;
  anonymous?: boolean;
  permissionLevel?: "manage" | "read";
  visitorKind?: DashboardVisitorKind;
  signedIn?: boolean;
  onSignIn?: () => void;
}) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={client}>
      <CoreI18nProvider locale="en">
        <DashboardVisitorProvider visitorKind={visitorKind ?? (anonymous ? "anonymous" : "member")}>
          <PublicFormSessionProvider value={{ isSignedIn: signedIn, onSignIn }}>
            <SubmitPermissionProvider permissionLevel={permissionLevel}>
              {children}
            </SubmitPermissionProvider>
          </PublicFormSessionProvider>
        </DashboardVisitorProvider>
      </CoreI18nProvider>
    </QueryClientProvider>
  );
}

function PreviewHarness({ form, previewOnly = false }: { form: FormVO; previewOnly?: boolean }) {
  const [fullscreen, setFullscreen] = useState(false);
  const fullscreenState: PreviewFullscreenState = { fullscreen, setFullscreen };
  return (
    <>
      {!previewOnly ? (
        <button onClick={() => setFullscreen(true)} type="button">
          Test fullscreen
        </button>
      ) : null}
      <FormDetailView
        fullscreenState={fullscreenState}
        orpc={makeOrpc(form)}
        previewOnly={previewOnly}
        slug={form.nodeId}
      />
    </>
  );
}

/** Posts a `busa.submit()` from the custom page, the way the sandbox bridge does. */
const submitFromFrame = (frame: HTMLIFrameElement, values: Record<string, unknown>) =>
  window.dispatchEvent(
    new MessageEvent("message", {
      source: frame.contentWindow,
      data: { type: "busa:submit", values },
    }),
  );

const renderDetail = (
  form: FormVO,
  mutationFn: (input: unknown) => Promise<unknown>,
  visitorKind: DashboardVisitorKind = "member",
  signedIn = false,
) => {
  const orpc = makeOrpc(form);
  orpc.forms.submit.mutationOptions = () => ({ mutationFn }) as never;
  return render(
    <Providers onSignIn={() => {}} signedIn={signedIn} visitorKind={visitorKind}>
      <FormDetailView
        fullscreenState={{ fullscreen: false, setFullscreen: () => {} }}
        orpc={orpc}
        slug={form.nodeId}
      />
    </Providers>,
  );
};

const signInRequiredError = () =>
  new ORPCError("FORBIDDEN", {
    message: FORM_SIGN_IN_REQUIRED_MESSAGE,
    data: { errorCode: FORM_SIGN_IN_REQUIRED_ERROR_CODE },
  });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.dismiss).mockClear();
});

describe("FormDetailView preview parity", () => {
  it("does not carry a response or an old in-flight result into a different Form route", async () => {
    let finishFirst:
      | ((value: { changeRequestId: string; status: "pending_review" }) => void)
      | undefined;
    const first = { ...generatedForm, id: "first", nodeId: "first-node" };
    const second = { ...generatedForm, id: "second", nodeId: "second-node", name: "Second form" };
    const mutation = vi.fn(
      () =>
        new Promise<{ changeRequestId: string; status: "pending_review" }>((resolve) => {
          finishFirst = resolve;
        }),
    );
    const orpc = makeOrpc(first);
    orpc.forms.getByNode.queryOptions = (({ input }: { input: { nodeId: string } }) => ({
      queryKey: ["forms", input.nodeId],
      queryFn: async () => (input.nodeId === first.nodeId ? first : second),
    })) as never;
    orpc.forms.submit.mutationOptions = () => ({ mutationFn: mutation }) as never;
    function RouteHarness() {
      const [slug, setSlug] = useState(first.nodeId);
      return (
        <>
          <button type="button" onClick={() => setSlug(second.nodeId)}>
            Open second form
          </button>
          <FormDetailView
            fullscreenState={{ fullscreen: false, setFullscreen: () => {} }}
            orpc={orpc}
            slug={slug}
          />
        </>
      );
    }
    render(
      <Providers anonymous>
        <RouteHarness />
      </Providers>,
    );
    fireEvent.change(await screen.findByRole("textbox", { name: "Your name" }), {
      target: { value: "First draft" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(mutation).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Open second form" }));
    await screen.findByRole("heading", { name: "Second form" });
    expect((screen.getByRole("textbox", { name: "Your name" }) as HTMLInputElement).value).toBe("");
    finishFirst?.({ changeRequestId: "old-cr", status: "pending_review" });
    await waitFor(() => expect(screen.queryByText("old-cr")).toBeNull());
    expect(screen.getByRole("textbox", { name: "Your name" })).not.toBeNull();
  });

  it("can retrieve the same receipt after an uncertain last-slot submission updates the count", async () => {
    let count = 0;
    let sawFull = false;
    const form = {
      ...generatedForm,
      share: { isPublic: true, anonymousSubmit: true, showSubmitAnother: true, submitLimit: 1 },
    };
    const mutation = vi
      .fn()
      .mockImplementationOnce(async () => {
        count = 1;
        throw new Error("Response lost");
      })
      .mockResolvedValue({ changeRequestId: "last-slot-cr", status: "pending_review" });
    const orpc = makeOrpc(form);
    orpc.forms.getByNode.queryOptions = () =>
      ({
        queryKey: ["forms", form.nodeId],
        queryFn: async () => {
          if (count === 1) sawFull = true;
          return { ...form, submissionCount: count };
        },
        refetchInterval: 10,
      }) as never;
    orpc.forms.submit.mutationOptions = () => ({ mutationFn: mutation }) as never;
    render(
      <Providers anonymous>
        <FormDetailView
          fullscreenState={{ fullscreen: false, setFullscreen: () => {} }}
          orpc={orpc}
          slug={form.nodeId}
        />
      </Providers>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Submit" }));
    await screen.findByRole("alert");
    await waitFor(() => expect(sawFull).toBe(true));
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Submit" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await screen.findByText("Your submission was sent for review.");
    expect(screen.queryByText("last-slot-cr")).toBeNull();
    expect(screen.getByText("This form is no longer accepting submissions")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Fill out another response" })).toBeNull();
    expect(mutation).toHaveBeenCalledTimes(2);
    expect(mutation.mock.calls[0]?.[0].idempotencyKey).toBeTruthy();
    expect(mutation.mock.calls[1]?.[0].idempotencyKey).toBe(
      mutation.mock.calls[0]?.[0].idempotencyKey,
    );
  });

  it("keeps HTTP response keys through retries and creates a new key for another response", async () => {
    vi.stubGlobal("crypto", {
      getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
    });
    const form = {
      ...generatedForm,
      share: { isPublic: true, anonymousSubmit: true, showSubmitAnother: true },
    };
    const mutation = vi
      .fn()
      .mockRejectedValueOnce(new Error("Connection lost after sending"))
      .mockResolvedValue({ changeRequestId: "cr-accepted", status: "pending_review" });
    const orpc = makeOrpc(form);
    orpc.forms.submit.mutationOptions = () => ({ mutationFn: mutation }) as never;
    render(
      <Providers anonymous>
        <FormDetailView
          fullscreenState={{ fullscreen: false, setFullscreen: () => {} }}
          orpc={orpc}
          slug={form.nodeId}
        />
      </Providers>,
    );
    fireEvent.change(await screen.findByRole("textbox", { name: "Your name" }), {
      target: { value: "Ada" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await screen.findByText("Connection lost after sending");
    expect((screen.getByRole("textbox", { name: "Your name" }) as HTMLInputElement).value).toBe(
      "Ada",
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fill out another response" }));
    const clean = (await screen.findByRole("textbox", { name: "Your name" })) as HTMLInputElement;
    expect(clean.value).toBe("");
    fireEvent.change(clean, { target: { value: "Grace" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await screen.findByRole("button", { name: "Fill out another response" });
    expect(mutation).toHaveBeenCalledTimes(3);
    const keys = mutation.mock.calls.map(([input]) => input.idempotencyKey);
    expect(keys[0]).toBeTruthy();
    expect(keys[0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("announces a response-key failure and allows the next submission to retry", async () => {
    const getRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
    vi.stubGlobal("crypto", {
      getRandomValues: vi
        .fn()
        .mockImplementationOnce(() => {
          throw new Error("Random source unavailable");
        })
        .mockImplementation(getRandomValues),
    });
    const mutation = vi
      .fn()
      .mockResolvedValue({ changeRequestId: "cr-after-retry", status: "pending_review" });
    renderDetail(generatedForm, mutation, "anonymous");

    fireEvent.click(await screen.findByRole("button", { name: "Submit" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        coreMessagesByLocale.en.form.submitFailed,
        expect.objectContaining({ description: "Random source unavailable" }),
      ),
    );
    expect(mutation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await screen.findByText("Your submission was sent for review.");
    expect(screen.queryByText("cr-after-retry")).toBeNull();
    expect(mutation).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "shows a full collection before mounting inputs (custom: %s)",
    async (custom) => {
      const form = {
        ...(custom ? customForm : generatedForm),
        share: { isPublic: true, anonymousSubmit: true, showSubmitAnother: true, submitLimit: 2 },
        submissionCount: 2,
      };
      const { container } = render(
        <Providers anonymous>
          <PreviewHarness form={form} />
        </Providers>,
      );
      await screen.findByText("This form is no longer accepting submissions");
      expect(screen.getByRole("heading", { name: form.name })).not.toBeNull();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(container.querySelector("iframe")).toBeNull();
      expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
    },
  );

  it("retains an open response when the server reports the collection filled meanwhile", async () => {
    const form = { ...generatedForm, share: { isPublic: true, anonymousSubmit: true } };
    const mutation = vi.fn(async () => {
      throw new ORPCError("TOO_MANY_REQUESTS", {
        message: FORM_SUBMISSION_LIMIT_REACHED_MESSAGE,
        data: { errorCode: FORM_SUBMISSION_LIMIT_REACHED_ERROR_CODE },
      });
    });
    const orpc = makeOrpc(form);
    orpc.forms.submit.mutationOptions = () => ({ mutationFn: mutation }) as never;
    render(
      <Providers anonymous>
        <FormDetailView
          fullscreenState={{ fullscreen: false, setFullscreen: () => {} }}
          orpc={orpc}
          slug={form.nodeId}
        />
      </Providers>,
    );
    const input = await screen.findByRole("textbox", { name: "Your name" });
    fireEvent.change(input, { target: { value: "Preserved" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Your answers are still on this page.",
    );
    expect(screen.getByRole("textbox", { name: "Your name" })).toBe(input);
    expect((input as HTMLInputElement).value).toBe("Preserved");
    expect((screen.getByRole("button", { name: "Submit" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("keeps successful feedback but omits another response after the last slot", async () => {
    render(
      <Providers anonymous>
        <PreviewHarness
          form={{
            ...generatedForm,
            share: {
              isPublic: true,
              anonymousSubmit: true,
              submitLimit: 1,
              showSubmitAnother: true,
            },
          }}
        />
      </Providers>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Submit" }));
    await screen.findByText("Your submission was sent for review.");
    expect(screen.queryByText("cr-1")).toBeNull();
    expect(screen.getByText("This form is no longer accepting submissions")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Fill out another response" })).toBeNull();
  });

  it("initializes a new custom document only for an intentional new response", async () => {
    render(
      <Providers anonymous>
        <PreviewHarness
          form={{
            ...customForm,
            share: { ...customForm.share, showSubmitAnother: true },
          }}
        />
      </Providers>,
    );
    const first = (await screen.findByTitle("Form")) as HTMLIFrameElement;
    window.dispatchEvent(
      new MessageEvent("message", {
        source: first.contentWindow,
        data: { type: "busa:submit", values: { name: "Ada" } },
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Fill out another response" }));
    const second = (await screen.findByTitle("Form")) as HTMLIFrameElement;
    expect(second).not.toBe(first);
    expect(second.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
  });

  it("keeps attribution outside the custom document and through success, with a safe one-line link", async () => {
    render(
      <Providers anonymous>
        <FormBrandingProvider
          value={{
            href: "https://busabase.com",
            logoUrl: "/assets/logos/busabase-logo-horizontal.svg",
          }}
        >
          <PreviewHarness form={customForm} />
        </FormBrandingProvider>
      </Providers>,
    );
    const frame = (await screen.findByTitle("Form")) as HTMLIFrameElement;
    const link = screen.getByRole("link", { name: "Powered by Busabase" });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.closest("[data-form-branding]")).not.toBeNull();
    expect(frame.parentElement?.contains(link)).toBe(false);
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: { type: "busa:submit", values: {} },
      }),
    );
    await screen.findByText("Your submission was sent for review.");
    expect(screen.getByRole("link", { name: "Powered by Busabase" })).not.toBeNull();
  });

  it.each([false, true])(
    "asks a signed-out recipient to sign in before mounting fields or a custom iframe (custom: %s)",
    async (custom) => {
      const form = {
        ...(custom ? customForm : generatedForm),
        share: { isPublic: true, anonymousSubmit: false },
      };
      const onSignIn = vi.fn();
      const { container } = render(
        <Providers anonymous onSignIn={onSignIn}>
          <PreviewHarness form={form} />
        </Providers>,
      );
      await screen.findByRole("heading", { name: form.name });
      expect(screen.getByText(form.description)).not.toBeNull();
      expect(screen.getByText(coreMessagesByLocale.en.form.signInRequired)).not.toBeNull();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(container.querySelector("iframe")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Sign in and fill in" }));
      expect(onSignIn).toHaveBeenCalledOnce();
      expect(screen.queryByRole("tablist")).toBeNull();
    },
  );

  it("keeps the sign-in gate closed when a host offers no authentication action", async () => {
    render(
      <Providers anonymous>
        <PreviewHarness
          form={{ ...generatedForm, share: { isPublic: true, anonymousSubmit: false } }}
        />
      </Providers>,
    );
    await screen.findByText(coreMessagesByLocale.en.form.signInRequired);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
  });

  it("lets a signed-in recipient fill a login-required public form without gaining management controls", async () => {
    render(
      <Providers anonymous signedIn>
        <PreviewHarness
          form={{ ...generatedForm, share: { isPublic: true, anonymousSubmit: false } }}
        />
      </Providers>,
    );
    await screen.findByRole("textbox", { name: "Your name" });
    expect(screen.queryByText(coreMessagesByLocale.en.form.signInRequired)).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(await screen.findByText("Your submission was sent for review.")).not.toBeNull();
  });

  it("does not give an embed a Cloud authentication action", async () => {
    render(
      <Providers visitorKind="embed">
        <PreviewHarness
          form={{ ...generatedForm, share: { isPublic: true, anonymousSubmit: false } }}
        />
      </Providers>,
    );
    await screen.findByRole("textbox", { name: "Your name" });
    expect(screen.queryByRole("button", { name: "Sign in and fill in" })).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("keeps the field value and offers reauthentication when the server rejects an expired session", async () => {
    const form = { ...generatedForm, share: { isPublic: true, anonymousSubmit: false } };
    const mutation = vi.fn(async () => {
      throw new ORPCError("FORBIDDEN", {
        message: FORM_SIGN_IN_REQUIRED_MESSAGE,
        data: { errorCode: FORM_SIGN_IN_REQUIRED_ERROR_CODE },
      });
    });
    const orpc = makeOrpc(form);
    orpc.forms.submit.mutationOptions = () => ({ mutationFn: mutation }) as never;
    const onSignIn = vi.fn();
    render(
      <Providers anonymous signedIn onSignIn={onSignIn}>
        <FormDetailView
          fullscreenState={{ fullscreen: false, setFullscreen: () => {} }}
          orpc={orpc}
          slug={form.nodeId}
        />
      </Providers>,
    );
    const input = await screen.findByRole("textbox", { name: "Your name" });
    fireEvent.change(input, { target: { value: "Retained draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      coreMessagesByLocale.en.form.sessionExpired,
    );
    expect(screen.getByRole("textbox", { name: "Your name" })).toBe(input);
    expect((input as HTMLInputElement).value).toBe("Retained draft");
    expect((screen.getByRole("button", { name: "Submit" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    expect(onSignIn).toHaveBeenCalledOnce();
    expect(mutation).toHaveBeenCalledOnce();
  });

  it("keeps the custom iframe, raises a persistent sign-in toast, and resurfaces it instead of resubmitting", async () => {
    const form = { ...customForm, share: { isPublic: true, anonymousSubmit: false } };
    const mutation = vi.fn(async () => {
      throw new ORPCError("FORBIDDEN", {
        message: FORM_SIGN_IN_REQUIRED_MESSAGE,
        data: { errorCode: FORM_SIGN_IN_REQUIRED_ERROR_CODE },
      });
    });
    const orpc = makeOrpc(form);
    orpc.forms.submit.mutationOptions = () => ({ mutationFn: mutation }) as never;
    const onSignIn = vi.fn();
    render(
      <Providers anonymous signedIn onSignIn={onSignIn}>
        <FormDetailView
          fullscreenState={{ fullscreen: false, setFullscreen: () => {} }}
          orpc={orpc}
          slug={form.nodeId}
        />
      </Providers>,
    );
    const frame = (await screen.findByTitle("Form")) as HTMLIFrameElement;
    const message = () =>
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          data: { type: "busa:submit", values: { name: "Retained" } },
        }),
      );
    message();
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
    const [text, options] = vi.mocked(toast.error).mock.calls[0] ?? [];
    expect(text).toBe(coreMessagesByLocale.en.form.sessionExpired);
    expect(options).toMatchObject({
      id: `form-submit:${form.nodeId}`,
      duration: Number.POSITIVE_INFINITY,
      action: { label: coreMessagesByLocale.en.form.signInAgain },
    });
    (options?.action as unknown as { onClick: () => void }).onClick();
    expect(onSignIn).toHaveBeenCalledOnce();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTitle("Form")).toBe(frame);

    message();
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    expect(vi.mocked(toast.error).mock.calls[1]?.[0]).toBe(
      coreMessagesByLocale.en.form.sessionExpired,
    );
    expect(mutation).toHaveBeenCalledOnce();
  });

  it("offers a localized retry when loading the setup node fails, then enables setup after recovery", async () => {
    const getNode = vi
      .fn()
      .mockRejectedValueOnce(new Error("Untranslated server trace"))
      .mockResolvedValue({ node: { id: "node-1", name: "Intake", description: "" } });
    const orpc = makeOrpc(generatedForm);
    orpc.forms.getByNode.queryOptions = () =>
      ({
        queryKey: ["forms", "missing"],
        queryFn: async () => {
          throw new ORPCError("NOT_FOUND");
        },
      }) as never;
    orpc.nodes.get.queryOptions = () =>
      ({ queryKey: ["nodes", "missing"], queryFn: getNode }) as never;
    render(
      <Providers>
        <FormDetailView
          fullscreenState={{ fullscreen: false, setFullscreen: () => {} }}
          orpc={orpc}
          slug="missing"
        />
      </Providers>,
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(coreMessagesByLocale.en.form.setUpLoadFailed);
    expect(alert.textContent).not.toContain("Untranslated server trace");
    const setup = screen.getByRole("button", {
      name: "Connect this form to a Base",
    }) as HTMLButtonElement;
    expect(setup.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(setup.disabled).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("resolves a typed slug to the node id before creating a form and refreshes the slug lookup", async () => {
    const slug = "event-registration";
    const nodeId = "nod-event-1";
    let configured = false;
    const createdForm = {
      ...generatedForm,
      nodeId,
      name: "Event registration",
      description: "Choose a session.",
    };
    const create = vi.fn(async () => {
      configured = true;
      return createdForm;
    });
    const getByNode = vi.fn(async () => {
      if (!configured) throw new ORPCError("NOT_FOUND", { message: "Form not found" });
      return createdForm;
    });
    const defaults = makeOrpc(generatedForm);
    const orpc = {
      ...defaults,
      forms: {
        ...defaults.forms,
        create: { mutationOptions: () => ({ mutationFn: create }) },
        getByNode: {
          key: ({ input }: { input: { nodeId: string } }) => ["forms", input.nodeId],
          queryOptions: ({ input }: { input: { nodeId: string } }) => ({
            queryKey: ["forms", input.nodeId],
            queryFn: getByNode,
          }),
        },
      },
      nodes: {
        get: {
          queryOptions: () => ({
            queryKey: ["nodes", slug],
            queryFn: async () => ({
              node: { id: nodeId, name: createdForm.name, description: createdForm.description },
            }),
          }),
        },
      },
      bases: {
        list: {
          queryOptions: () => ({
            queryKey: ["bases"],
            queryFn: async () => [
              {
                id: "base-1",
                name: "Registrations",
                fields: [{ slug: "name", name: "Name", type: "text", required: true }],
              },
            ],
          }),
        },
      },
    } as unknown as BusabaseQueryUtils;
    render(
      <Providers>
        <FormDetailView
          fullscreenState={{ fullscreen: false, setFullscreen: () => {} }}
          orpc={orpc}
          slug={slug}
        />
      </Providers>,
    );
    const setup = await screen.findByRole("button", { name: "Connect this form to a Base" });
    await waitFor(() => expect((setup as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(setup);
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: "base-1" } });
    const save = screen.getByRole("button", { name: "Save form" });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);
    await screen.findByRole("heading", { name: createdForm.name });
    expect(create).toHaveBeenCalledWith(
      {
        nodeId,
        targetBaseId: "base-1",
        name: createdForm.name,
        description: createdForm.description,
        bindings: [{ inputName: "name", fieldSlug: "name" }],
      },
      expect.anything(),
    );
    expect(getByNode.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it.each([
    ["pending_review", false],
    ["pending_review", true],
    ["merged", false],
    ["merged", true],
  ] as const)(
    "gives public visitors a titled form without management controls and preserves %s feedback without an internal CR id (signed in: %s)",
    async (status, signedIn) => {
      const mutation = vi.fn(async () => ({ changeRequestId: "cr-1", status }));
      renderDetail(generatedForm, mutation, "anonymous", signedIn);
      await screen.findByRole("heading", { level: 1, name: generatedForm.name });
      expect(screen.getByText(generatedForm.description)).not.toBeNull();
      expect(screen.queryByRole("tablist")).toBeNull();
      expect(screen.queryByText(coreMessagesByLocale.en.form.private)).toBeNull();
      fireEvent.change(screen.getByRole("textbox", { name: "Your name" }), {
        target: { value: "Ada" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Submit" }));
      expect(
        await screen.findByText(
          status === "merged"
            ? coreMessagesByLocale.en.form.submissionMerged
            : coreMessagesByLocale.en.form.pendingReview,
        ),
      ).not.toBeNull();
      expect(screen.queryByText("cr-1")).toBeNull();
      expect(screen.queryByRole("textbox", { name: "Your name" })).toBeNull();
      expect(mutation).toHaveBeenCalledOnce();
    },
  );

  it("formats the public description, runs nothing in it, and omits an empty one", async () => {
    const form = {
      ...generatedForm,
      name: "<script>Title</script>",
      description: "**Bring** your ID <script>alert(1)</script><img src=x onerror=alert(1)>",
    };
    const { container, unmount } = render(
      <Providers anonymous>
        <PreviewHarness form={form} />
      </Providers>,
    );
    await screen.findByRole("heading", { name: form.name });
    expect((await screen.findByText("Bring")).tagName).toBe("STRONG");
    expect(container.querySelector("script, img, [onerror]")).toBeNull();
    unmount();
    render(
      <Providers anonymous>
        <PreviewHarness form={{ ...generatedForm, description: "  " }} />
      </Providers>,
    );
    const heading = await screen.findByRole("heading", { name: generatedForm.name });
    expect(heading.parentElement?.querySelector("p")).toBeNull();
  });

  it("leaves a public custom page in control of its title without source tabs or sandbox copy", async () => {
    const messages = coreMessagesByLocale.en;
    render(
      <Providers anonymous>
        <PreviewHarness form={customForm} previewOnly />
      </Providers>,
    );
    await screen.findByTitle(messages.form.tabForm);
    expect(screen.queryByRole("heading", { name: customForm.name })).toBeNull();
    expect(screen.queryByText(customForm.description)).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByText(messages.form.sandboxHint)).toBeNull();
    expect(screen.queryByText(messages.form.publicAnonymous)).toBeNull();
    expect(screen.queryByRole("button", { name: messages.airapp.enterFullscreen })).toBeNull();
  });

  it.each(["anonymous", "member", "embed"] as const)(
    "lets a custom page fill the surface without a preview frame for a %s visitor",
    async (visitorKind) => {
      const { container } = render(
        <Providers visitorKind={visitorKind}>
          <PreviewHarness form={customForm} />
        </Providers>,
      );
      const frame = await screen.findByTitle(coreMessagesByLocale.en.form.tabForm);
      expect(frame.style.height).toBe("");
      expect(frame.className).toContain("h-full");
      expect(frame.className).toContain("min-h-[30rem]");
      expect(frame.className).not.toContain("rounded-lg");
      expect(frame.closest(".max-w-4xl")).toBeNull();
      expect(container.querySelector("[data-preview-fullscreen-body]")?.className).toContain(
        "bg-background",
      );
    },
  );

  it("never names the sandbox for a generated form", async () => {
    render(
      <Providers>
        <PreviewHarness form={generatedForm} />
      </Providers>,
    );
    await screen.findByRole("tab", { name: coreMessagesByLocale.en.form.tabCode });
    expect(screen.queryByText(coreMessagesByLocale.en.form.sandboxHint)).toBeNull();
  });

  it("names the sandbox in the member tab row only while the Form tab is open", async () => {
    const messages = coreMessagesByLocale.en;
    render(
      <Providers>
        <PreviewHarness form={customForm} />
      </Providers>,
    );
    await screen.findByTitle(messages.form.tabForm);
    const hint = screen.getByText(messages.form.sandboxHint);
    expect(hint.closest("header")?.contains(screen.getByRole("tablist"))).toBe(true);

    fireEvent.mouseDown(screen.getByRole("tab", { name: messages.form.tabCode }));
    await waitFor(() => expect(screen.queryByText(messages.form.sandboxHint)).toBeNull());

    fireEvent.mouseDown(screen.getByRole("tab", { name: messages.form.tabForm }));
    expect(await screen.findByText(messages.form.sandboxHint)).not.toBeNull();
  });

  it("reports a member's failed custom-page submission as a toast, not a strip below the page", async () => {
    const mutation = vi.fn(async () => {
      throw new Error("Upstream unavailable");
    });
    const orpc = makeOrpc(customForm);
    orpc.forms.submit.mutationOptions = () => ({ mutationFn: mutation }) as never;
    render(
      <Providers>
        <FormDetailView
          fullscreenState={{ fullscreen: false, setFullscreen: () => {} }}
          orpc={orpc}
          slug={customForm.nodeId}
        />
      </Providers>,
    );
    const frame = (await screen.findByTitle("Form")) as HTMLIFrameElement;
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: { type: "busa:submit", values: { name: "Ada" } },
      }),
    );
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
    expect(toast.error).toHaveBeenCalledWith(coreMessagesByLocale.en.form.submitFailed, {
      id: `form-submit:${customForm.nodeId}`,
      description: "Upstream unavailable",
      duration: 8000,
    });
    expect(screen.queryByText("Upstream unavailable")).toBeNull();
    expect(screen.getByTitle("Form")).toBe(frame);
  });

  it("spells out every toast field so a reused id cannot inherit the last toast", async () => {
    // sonner merges a call into the toast already holding the id; a field left
    // off would show the previous reason or the previous "Sign in again".
    const mutation = vi
      .fn()
      .mockRejectedValueOnce(new Error("Upstream unavailable"))
      .mockRejectedValueOnce(signInRequiredError());
    renderDetail(customForm, mutation, "anonymous");
    const frame = (await screen.findByTitle("Form")) as HTMLIFrameElement;

    submitFromFrame(frame, { name: "Ada" });
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    submitFromFrame(frame, { name: "Ada" });
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));

    const [failure, expired] = vi.mocked(toast.error).mock.calls;
    expect(failure?.[0]).toBe(coreMessagesByLocale.en.form.submitFailed);
    expect(failure?.[1]).toHaveProperty("action", undefined);
    expect(Object.keys(failure?.[1] ?? {})).toEqual(
      expect.arrayContaining(["id", "description", "duration", "action"]),
    );
    expect(expired?.[0]).toBe(coreMessagesByLocale.en.form.sessionExpired);
    expect(expired?.[1]).toHaveProperty("description", undefined);
    expect(Object.keys(expired?.[1] ?? {})).toEqual(
      expect.arrayContaining(["id", "description", "duration", "action"]),
    );
  });

  it("clears the submit toast after a successful retry and drops the sandbox note with the page", async () => {
    const mutation = vi
      .fn()
      .mockRejectedValueOnce(new Error("Upstream unavailable"))
      .mockResolvedValueOnce({ changeRequestId: "cr-2", status: "pending_review" });
    renderDetail(customForm, mutation);
    const frame = (await screen.findByTitle("Form")) as HTMLIFrameElement;
    expect(screen.getByText(coreMessagesByLocale.en.form.sandboxHint)).not.toBeNull();

    submitFromFrame(frame, { name: "Ada" });
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
    expect(toast.dismiss).not.toHaveBeenCalled();

    submitFromFrame(frame, { name: "Ada" });
    expect(await screen.findByText("cr-2")).not.toBeNull();
    expect(toast.dismiss).toHaveBeenCalledWith(`form-submit:${customForm.nodeId}`);
    expect(screen.queryByTitle("Form")).toBeNull();
    expect(screen.queryByText(coreMessagesByLocale.en.form.sandboxHint)).toBeNull();
  });

  it("closes an open submit toast when the Form unmounts", async () => {
    const { unmount } = renderDetail(customForm, async () => {
      throw new Error("Upstream unavailable");
    });
    const frame = (await screen.findByTitle("Form")) as HTMLIFrameElement;
    submitFromFrame(frame, { name: "Ada" });
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
    expect(toast.dismiss).not.toHaveBeenCalled();

    unmount();
    expect(toast.dismiss).toHaveBeenCalledWith(`form-submit:${customForm.nodeId}`);
  });

  it.each(["member", "embed"] as const)(
    "treats a sign-in rejection as an ordinary failure for a %s visitor",
    async (visitorKind) => {
      renderDetail(
        customForm,
        async () => {
          throw signInRequiredError();
        },
        visitorKind,
      );
      const frame = (await screen.findByTitle("Form")) as HTMLIFrameElement;
      submitFromFrame(frame, { name: "Ada" });
      await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
      expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
        coreMessagesByLocale.en.form.submitFailed,
      );
      expect(vi.mocked(toast.error).mock.calls[0]?.[1]).toHaveProperty("action", undefined);
    },
  );

  it("announces a collection that fills mid-fill once, keeps the page, and resurfaces it without resubmitting", async () => {
    const form = {
      ...customForm,
      share: { isPublic: true, anonymousSubmit: true, submitLimit: 5 },
    };
    const mutation = vi.fn(async () => {
      throw new ORPCError("TOO_MANY_REQUESTS", {
        message: FORM_SUBMISSION_LIMIT_REACHED_MESSAGE,
        data: { errorCode: FORM_SUBMISSION_LIMIT_REACHED_ERROR_CODE },
      });
    });
    renderDetail(form, mutation, "anonymous");
    const frame = (await screen.findByTitle("Form")) as HTMLIFrameElement;
    submitFromFrame(frame, { name: "Ada" });
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
    expect(toast.error).toHaveBeenCalledWith(
      coreMessagesByLocale.en.form.collectionClosedDuringFill,
      {
        id: `form-submit:${form.nodeId}`,
        description: undefined,
        duration: Number.POSITIVE_INFINITY,
        action: undefined,
      },
    );
    expect(screen.getByTitle("Form")).toBe(frame);
    expect(screen.queryByRole("alert")).toBeNull();

    submitFromFrame(frame, { name: "Ada" });
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    expect(vi.mocked(toast.error).mock.calls[1]?.[0]).toBe(
      coreMessagesByLocale.en.form.collectionClosedDuringFill,
    );
    expect(mutation).toHaveBeenCalledOnce();
  });

  it("opens a full custom Form on the closed panel without the page, its sandbox note or a toast", async () => {
    const form = {
      ...customForm,
      share: { isPublic: true, anonymousSubmit: true, submitLimit: 2 },
      submissionCount: 2,
    };
    const { container } = render(
      <Providers>
        <PreviewHarness form={form} />
      </Providers>,
    );
    await screen.findByText("This form is no longer accepting submissions");
    expect(container.querySelector("iframe")).toBeNull();
    expect(screen.queryByText(coreMessagesByLocale.en.form.sandboxHint)).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("raises no toast for a custom page's submission that settles after leaving that Form", async () => {
    let failFirst: ((error: Error) => void) | undefined;
    const first = { ...customForm, id: "first", nodeId: "first-node" };
    const second = { ...customForm, id: "second", nodeId: "second-node" };
    const orpc = makeOrpc(first);
    orpc.forms.getByNode.queryOptions = (({ input }: { input: { nodeId: string } }) => ({
      queryKey: ["forms", input.nodeId],
      queryFn: async () => (input.nodeId === first.nodeId ? first : second),
    })) as never;
    orpc.forms.submit.mutationOptions = () =>
      ({
        mutationFn: () =>
          new Promise((_, reject) => {
            failFirst = reject;
          }),
      }) as never;
    function RouteHarness() {
      const [slug, setSlug] = useState(first.nodeId);
      return (
        <>
          <button type="button" onClick={() => setSlug(second.nodeId)}>
            Open second form
          </button>
          <FormDetailView
            fullscreenState={{ fullscreen: false, setFullscreen: () => {} }}
            orpc={orpc}
            slug={slug}
          />
        </>
      );
    }
    render(
      <Providers>
        <RouteHarness />
      </Providers>,
    );
    submitFromFrame((await screen.findByTitle("Form")) as HTMLIFrameElement, { name: "Ada" });
    await waitFor(() => expect(failFirst).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Open second form" }));
    await waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith(`form-submit:${first.nodeId}`));
    failFirst?.(new Error("Upstream unavailable"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("keeps a generated form's submit failure inline beside its button without a toast", async () => {
    const mutation = vi.fn(async () => {
      throw new Error("Upstream unavailable");
    });
    const orpc = makeOrpc(generatedForm);
    orpc.forms.submit.mutationOptions = () => ({ mutationFn: mutation }) as never;
    render(
      <Providers>
        <FormDetailView
          fullscreenState={{ fullscreen: false, setFullscreen: () => {} }}
          orpc={orpc}
          slug={generatedForm.nodeId}
        />
      </Providers>,
    );
    fireEvent.change(await screen.findByRole("textbox", { name: "Your name" }), {
      target: { value: "Ada" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(await screen.findByText("Upstream unavailable")).not.toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("keeps member source controls but restricts title settings to managers", async () => {
    render(
      <Providers permissionLevel="read">
        <PreviewHarness form={generatedForm} />
      </Providers>,
    );
    await screen.findByRole("tab", { name: "Code" });
    expect(screen.queryByRole("tab", { name: "Settings" })).toBeNull();
  });

  it("keeps title details and field instructions together in manager settings", async () => {
    render(
      <Providers>
        <PreviewHarness form={generatedForm} />
      </Providers>,
    );
    const settings = await screen.findByRole("tab", { name: "Settings" });
    fireEvent.mouseDown(settings);
    expect((screen.getByRole("textbox", { name: "Form title" }) as HTMLInputElement).value).toBe(
      generatedForm.name,
    );
    expect(screen.getByRole("textbox", { name: "Form description (optional)" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Save instructions" })).not.toBeNull();
  });

  it("explains a legacy whiteboard binding and disables submission without showing an input", async () => {
    render(
      <Providers>
        <PreviewHarness
          form={{
            ...generatedForm,
            bindings: [...generatedForm.bindings, { inputName: "drawing", fieldSlug: "drawing" }],
            boundFields: [
              ...generatedForm.boundFields,
              { slug: "drawing", name: "Drawing", type: "whiteboard", choices: [] },
            ],
          }}
        />
      </Providers>,
    );
    const notice = await screen.findByRole("alert");
    expect(notice.textContent).toContain("remove the whiteboard binding");
    expect(screen.queryByRole("textbox", { name: "Drawing" })).toBeNull();
    expect((screen.getByRole("button", { name: "Submit" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("blocks a custom form when an unbound whiteboard becomes required", async () => {
    const { container } = render(
      <Providers>
        <PreviewHarness
          form={{
            ...customForm,
            configurationIssues: ["required_whiteboard"],
          }}
        />
      </Providers>,
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "make the whiteboard optional",
    );
    expect(container.querySelector("iframe")).toBeNull();
  });

  it("keeps the custom iframe mounted while Code switches into fullscreen Form preview", async () => {
    const messages = coreMessagesByLocale.en;
    const { container } = render(
      <Providers>
        <PreviewHarness form={customForm} />
      </Providers>,
    );

    const frame = await screen.findByTitle(messages.form.tabForm);
    frame.setAttribute("data-test-identity", "custom-form-frame");
    fireEvent.mouseDown(screen.getByRole("tab", { name: messages.form.tabCode }));
    expect(screen.getByText(messages.form.pageSource)).not.toBeNull();
    expect(container.querySelectorAll("iframe")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Test fullscreen" }));

    await waitFor(() => {
      expect(
        screen.getByRole("tab", { name: messages.form.tabForm }).getAttribute("data-state"),
      ).toBe("active");
    });
    expect(container.querySelectorAll("iframe")).toHaveLength(1);
    expect(container.querySelector("iframe")?.getAttribute("data-test-identity")).toBe(
      "custom-form-frame",
    );
    expect(container.querySelector('[data-form-fullscreen="true"]')).not.toBeNull();
    expect(container.querySelector("iframe")?.className).toContain("h-full");
  });

  it("keeps generated field values while the same preview surface enters fullscreen", async () => {
    const { container } = render(
      <Providers>
        <PreviewHarness form={generatedForm} />
      </Providers>,
    );

    const input = await screen.findByRole("textbox", { name: "Your name" });
    fireEvent.change(input, { target: { value: "Ada" } });
    expect((input as HTMLInputElement).value).toBe("Ada");

    fireEvent.click(screen.getByRole("button", { name: "Test fullscreen" }));

    await waitFor(() =>
      expect(container.querySelector('[data-form-fullscreen="true"]')).not.toBeNull(),
    );
    expect((screen.getByRole("textbox", { name: "Your name" }) as HTMLInputElement).value).toBe(
      "Ada",
    );
  });

  it("renders a preview-only Side Panel surface with local fullscreen controls", async () => {
    const messages = coreMessagesByLocale.en;
    const { container } = render(
      <Providers>
        <PreviewHarness form={customForm} previewOnly />
      </Providers>,
    );

    await screen.findByTitle(messages.form.tabForm);
    expect(screen.queryByRole("heading", { name: customForm.name })).toBeNull();
    expect(screen.queryByRole("tab", { name: messages.form.tabCode })).toBeNull();
    expect(screen.getByText(messages.form.tabForm, { selector: "span" })).not.toBeNull();
    expect(screen.queryByText(messages.form.sandboxHint)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: messages.airapp.enterFullscreen }));
    await waitFor(() =>
      expect(container.querySelector('[data-form-fullscreen="true"]')).not.toBeNull(),
    );
    expect(container.querySelectorAll("iframe")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: messages.airapp.exitFullscreen }));
    await waitFor(() =>
      expect(container.querySelector('[data-form-fullscreen="true"]')).toBeNull(),
    );
  });
});
