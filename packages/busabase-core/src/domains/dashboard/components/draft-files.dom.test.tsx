// @vitest-environment jsdom

import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BusabaseORPCClient } from "busabase-contract/api-client/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreI18nProvider } from "../../../i18n";
import { NewTaskDialog } from "../../tasks/components/new-task-dialog";
import { commentsClientFromOrpc } from "../helpers/comments-client";
import { CommentComposer } from "./comment-composer";
import { SubmitPermissionProvider } from "./split-submit-button";

/** The server has the bytes of every file already, except of those it is told to refuse. */
const serve = (refuse: { names: string[] } = { names: [] }) => {
  const server = {
    agents: { catalog: vi.fn(async () => []) },
    assets: {
      createUploadUrl: vi.fn(async ({ fileName }: { fileName: string }) => {
        if (refuse.names.includes(fileName)) throw new Error("No room left");
        return {
          assetId: `ast_${fileName.replace(/\W/g, "_")}`,
          attachmentId: "att_1",
          duplicate: true,
          publicUrl: "/x",
          storageKey: "x",
          uploadUrl: "/x",
        };
      }),
    },
    comments: { create: vi.fn(async () => ({})), mentionable: vi.fn(async () => []) },
    personalTasks: { list: vi.fn(async () => ({ items: [], total: 0 })) },
    spaces: { members: vi.fn(async () => []), teams: vi.fn(async () => []) },
    tasks: { create: vi.fn(async () => ({ groupId: null, tasks: [] })) },
    waiting: { list: vi.fn(async () => ({})) },
  };
  return { orpc: createTanstackQueryUtils(server as unknown as BusabaseORPCClient), server };
};

const show = (node: ReactNode, permissionLevel: "read" | "changeRequest" = "changeRequest") =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CoreI18nProvider locale="en">
        <SubmitPermissionProvider permissionLevel={permissionLevel}>
          {node}
        </SubmitPermissionProvider>
      </CoreI18nProvider>
    </QueryClientProvider>,
  );

const pdf = new File(["1"], "offer.pdf", { type: "application/pdf" });
const png = new File(["1"], "shelf.png", { type: "image/png" });
const zip = new File(["1"], "setup.zip", { type: "application/zip" });
const PDF = "[offer.pdf](/api/assets/ast_offer_pdf/raw)";
const PNG = "![shelf.png](/api/assets/ast_shelf_png/raw)";
const ZIP = "[setup.zip](/api/assets/ast_setup_zip/raw)";

const pick = (...files: File[]) =>
  fireEvent.change(document.querySelector("[data-attach-files]") as HTMLInputElement, {
    target: { files },
  });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const write = (box: HTMLElement, value: string) =>
  fireEvent.change(box, { target: { value, selectionStart: value.length } });

const composer = (
  props: Partial<Parameters<typeof CommentComposer>[0]> = {},
  refuse?: string[],
) => {
  const { orpc, server } = serve({ names: refuse ?? [] });
  const onSubmit = vi.fn(async (_: { body: string }) => undefined);
  const node = (
    <CommentComposer
      client={commentsClientFromOrpc(orpc)}
      isPending={false}
      onSubmit={onSubmit}
      subjectId="nod_1"
      subjectType="node"
      submitLabel="Send"
      {...props}
    />
  );
  return { node, onSubmit, server };
};

afterEach(cleanup);

describe("files in a comment", () => {
  it("can be picked, dropped and pasted, and go along below the words", async () => {
    const { node, onSubmit } = composer();
    show(node);
    const box = screen.getByRole("textbox");
    write(box, "  Is this right?  ");
    pick(pdf);
    fireEvent.drop(box, { dataTransfer: { files: [zip], types: ["Files"] } });
    fireEvent.paste(box, { clipboardData: { files: [png], getData: () => "" } });
    // Not before every file is there: one that is missing would be missing without a word.
    expect(button("Send").disabled).toBe(true);
    await waitFor(() => expect(button("Send").disabled).toBe(false));
    fireEvent.click(button("Send"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0].body).toBe(`Is this right?\n\n${PDF}\n\n${ZIP}\n\n${PNG}`);
    await waitFor(() => expect(document.querySelector("[data-draft-files]")).toBeNull());
    expect(button("Send").disabled).toBe(true);
  });

  it("can be all there is, and can be taken out again", async () => {
    const { node, onSubmit } = composer();
    show(node);
    expect(button("Send").disabled).toBe(true);
    pick(pdf, zip);
    await waitFor(() => expect(button("Send").disabled).toBe(false));
    fireEvent.click(button("Remove offer.pdf"));
    fireEvent.click(button("Send"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0].body).toBe(ZIP);
  });

  it("holds the comment back while one is not uploaded, and tries it again", async () => {
    const refuse = { names: ["offer.pdf"] };
    const { orpc } = serve(refuse);
    const onSubmit = vi.fn(async () => undefined);
    const { node } = composer({ client: commentsClientFromOrpc(orpc), onSubmit });
    show(node);
    write(screen.getByRole("textbox"), "Here");
    pick(pdf);
    await screen.findByText(/No room left|Not uploaded/);
    expect(button("Send").disabled).toBe(true);
    refuse.names = [];
    fireEvent.click(button("Upload offer.pdf again"));
    await waitFor(() => expect(button("Send").disabled).toBe(false));
  });

  it("leaves words copied from a document alone, although they bring a picture", () => {
    const { node, server } = composer();
    show(node);
    const box = screen.getByRole("textbox");
    const words: Record<string, string> = { "text/html": "<b>39</b>", "text/plain": "39" };
    const isTaken = !fireEvent.paste(box, {
      clipboardData: { files: [png], getData: (type: string) => words[type] ?? "" },
    });
    expect(isTaken).toBe(false);
    expect(server.assets.createUploadUrl).not.toHaveBeenCalled();
    // A picture copied from a website says where it is from, and has no words.
    const picture: Record<string, string> = { "text/html": "<img src='x'>" };
    fireEvent.paste(box, {
      clipboardData: { files: [png], getData: (type: string) => picture[type] ?? "" },
    });
    expect(server.assets.createUploadUrl).toHaveBeenCalledTimes(1);
  });

  it("keeps the files of a comment that is changed", async () => {
    const { node, onSubmit } = composer({
      initial: {
        body: `@Bob look\n\n${PDF}\n\n${PNG}`,
        mentions: [
          { id: "m", type: "member", targetId: "bob", label: "Bob", start: 0, end: 4 },
        ] as never,
      },
    });
    show(node);
    const box = screen.getByRole<HTMLTextAreaElement>("textbox");
    expect(box.value).toBe("@Bob look");
    fireEvent.click(button("Remove shelf.png"));
    write(box, "@Bob look here");
    fireEvent.click(button("Send"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      body: `@Bob look here\n\n${PDF}`,
      mentions: [{ start: 0, end: 4 }],
    });
  });

  it("are not offered to somebody who may only read, nor where nobody could open them", () => {
    show(composer().node, "read");
    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
    fireEvent.drop(screen.getByRole("textbox"), {
      dataTransfer: { files: [pdf], types: ["Files"] },
    });
    expect(document.querySelector("[data-draft-files]")).toBeNull();
    cleanup();
    show(composer({ canAttach: false }).node);
    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
  });
});

describe("files in a new task", () => {
  it("are part of what the work needs", async () => {
    const { orpc, server } = serve();
    const onClose = vi.fn();
    show(<NewTaskDialog onClose={onClose} orpc={orpc} />);
    write(screen.getByLabelText("What needs doing"), "Check the offer");
    pick(pdf);
    const submit = button("Create without a person");
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(server.tasks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        tasks: [expect.objectContaining({ title: "Check the offer", brief: { materials: PDF } })],
      }),
    );
  });

  it("come along from what was written down before", async () => {
    const { orpc, server } = serve();
    show(
      <NewTaskDialog
        initial={{
          title: "Poster",
          materials: `Like this\n\n${PNG}`,
          startDate: null,
          dueDate: null,
        }}
        onClose={vi.fn()}
        orpc={orpc}
      />,
    );
    expect(screen.getByDisplayValue("Like this")).toBeTruthy();
    expect(screen.getByText("shelf.png")).toBeTruthy();
    fireEvent.click(button("Create without a person"));
    await waitFor(() => expect(server.tasks.create).toHaveBeenCalled());
    expect(server.tasks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        tasks: [expect.objectContaining({ brief: { materials: `Like this\n\n${PNG}` } })],
      }),
    );
  });
});
