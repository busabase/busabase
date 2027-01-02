import { createHash, randomUUID } from "node:crypto";
import {
  type AgentSessionStreamEventVO,
  CHANNEL_FILE_LIMITS,
  CHANNEL_FILE_METHODS as methods,
  type PromptAgentSessionInput,
} from "@acprouter/contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../../../db";
import { relayChannelFileRequest } from "./channel-files-logic";
import { withDashboardFiles } from "./dashboard-files";

vi.mock("./channel-files-logic", () => ({ relayChannelFileRequest: vi.fn() }));
const relay = vi.mocked(relayChannelFileRequest);
const db = {} as Database;
const input: PromptAgentSessionInput = {
  agentId: "agent",
  sessionId: "session",
  text: "Send the report",
};
const limits = { ...CHANNEL_FILE_LIMITS, chunkBytes: 3 };
const prepared = {
  transferId: randomUUID(),
  files: [],
  outputDirectory: "/private/out",
  expiresAt: new Date().toISOString(),
};
const emptyCommit = { ...prepared, ready: true as const };
const file = {
  kind: "file",
  filename: "in.pdf",
  mimeType: "application/pdf",
  data: "AP8BgA==",
} as const;
const empty = { ...file, filename: "empty.txt", data: "" };
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const done = { type: "turn_ended", stopReason: "end_turn" } as const;
const message = (text: string, messageId?: string): AgentSessionStreamEventVO => ({
  type: "session_update",
  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text }, messageId },
});

function reply(...events: AgentSessionStreamEventVO[]) {
  return vi.fn<Parameters<typeof withDashboardFiles>[3]>(async function* () {
    yield* events;
  });
}

function chunk(name: string, bytes = Buffer.from("abc"), offset = 0) {
  return {
    fileId: "export",
    name,
    mimeType: "text/plain",
    sizeBytes: bytes.length,
    sha256: sha256(bytes),
    offset,
    data: bytes.subarray(offset, offset + limits.chunkBytes).toString("base64"),
    eof: offset + limits.chunkBytes >= bytes.length,
  };
}

function exportTurn() {
  relay.mockResolvedValueOnce(prepared).mockResolvedValueOnce(emptyCommit);
  return relay;
}

const calls = () => relay.mock.calls.map(([, , method]) => method);
const reads = () =>
  relay.mock.calls
    .filter(([, , method]) => method === methods.read)
    .map(([, , , params]) => params);

describe("dashboard file transfers", () => {
  beforeEach(() => {
    relay.mockReset().mockResolvedValue({ released: true });
  });

  it("commits the full manifest and verified chunks once, then streams live exports before completion", async () => {
    const image = { kind: "image" as const, data: "AA==", mimeType: "image/png" };
    const audio = { kind: "audio" as const, data: "AQ==", mimeType: "audio/wav" };
    const request = { ...input, attachments: [file, image, empty, audio] };
    const bytes = Buffer.from(file.data, "base64");
    const committed = {
      ...prepared,
      ready: true,
      files: [
        { fileId: "input_1", path: "/private/b" },
        { fileId: "input_0", path: "/private/a" },
      ],
    };
    relay
      .mockResolvedValueOnce(committed)
      .mockResolvedValueOnce({ nextOffset: 3 })
      .mockResolvedValueOnce({ nextOffset: 4 })
      .mockResolvedValueOnce(committed)
      .mockResolvedValueOnce(chunk("汇总 1.pdf", bytes))
      .mockResolvedValueOnce(chunk("汇总 1.pdf", bytes, 3))
      .mockResolvedValueOnce(chunk("empty.txt", Buffer.alloc(0)));
    const first = message("Done [se");
    const second = message("nd:汇总 1.pdf] [send:汇总 1.pdf] [send:empty.txt]");
    const run = reply(first, second, done);
    const events = await Array.fromAsync(withDashboardFiles(db, request, limits, run));
    expect(run).toHaveBeenCalledOnce();
    const [{ text, attachments, channelFiles }] = run.mock.calls[0];
    expect(text).toContain(input.text);
    expect(text).toContain("[send:filename]");
    expect(JSON.parse(text.slice(text.lastIndexOf("\n") + 1))).toEqual({
      inputs: [
        { name: file.filename, path: "/private/a" },
        { name: empty.filename, path: "/private/b" },
      ],
      outputDirectory: prepared.outputDirectory,
    });
    expect(attachments).toEqual([image, audio]);
    const scope = { sessionId: input.sessionId, ...channelFiles };
    expect(channelFiles.transferId).toEqual(prepared.transferId);
    expect(relay).toHaveBeenNthCalledWith(1, db, input.agentId, methods.begin, {
      sessionId: input.sessionId,
      turnId: channelFiles.turnId,
      files: [
        {
          fileId: "input_0",
          name: file.filename,
          mimeType: file.mimeType,
          sizeBytes: 4,
          sha256: sha256(bytes),
        },
        {
          fileId: "input_1",
          name: empty.filename,
          mimeType: empty.mimeType,
          sizeBytes: 0,
          sha256: sha256(Buffer.alloc(0)),
        },
      ],
    });
    for (const offset of [0, 3]) {
      const part = bytes.subarray(offset, offset + limits.chunkBytes);
      expect(relay).toHaveBeenCalledWith(db, input.agentId, methods.write, {
        ...scope,
        fileId: "input_0",
        offset,
        data: part.toString("base64"),
        sha256: sha256(part),
      });
    }
    expect(calls()).toEqual([
      methods.begin,
      methods.write,
      methods.write,
      methods.commit,
      methods.read,
      methods.read,
      methods.read,
      methods.release,
    ]);
    expect(run.mock.invocationCallOrder[0]).toBeGreaterThan(relay.mock.invocationCallOrder[3]);
    expect(run.mock.invocationCallOrder[0]).toBeLessThan(relay.mock.invocationCallOrder[4]);
    expect(reads()).toEqual([
      { ...scope, path: "汇总 1.pdf", offset: 0, length: 3 },
      { ...scope, path: "汇总 1.pdf", offset: 3, length: 3 },
      { ...scope, path: "empty.txt", offset: 0, length: 3 },
    ]);
    expect(relay).toHaveBeenLastCalledWith(db, input.agentId, methods.release, scope);
    const resource = (name: string, blob: string) => ({
      type: "session_update",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "resource",
          resource: {
            uri: `attachment:///${encodeURIComponent(name)}`,
            blob,
            mimeType: "application/octet-stream",
          },
        },
      },
    });
    expect(events).toEqual([
      first,
      second,
      resource("汇总 1.pdf", file.data),
      resource("empty.txt", ""),
      done,
    ]);
  });

  it.each([
    { attachments: [file, empty], maxFiles: 1 },
    { attachments: [file], maxFileBytes: 3 },
    { attachments: [file, file], maxTotalBytes: 7 },
    { attachments: [{ ...file, data: "AB==" }] },
  ])("rejects invalid data or excess files before begin %#", async ({ attachments, ...caps }) => {
    const run = reply(done);
    const stream = withDashboardFiles(db, { ...input, attachments }, { ...limits, ...caps }, run);
    await expect(stream.next()).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(relay).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it.each(["begin", "offset", "commit", "missing path"] as const)(
    "never prompts after a failed %s and releases any acquired transfer",
    async (failure) => {
      const error = new Error("/private/path");
      if (failure === "begin") relay.mockRejectedValueOnce(error);
      else {
        relay
          .mockResolvedValueOnce(prepared)
          .mockResolvedValueOnce({ nextOffset: failure === "offset" ? 0 : 3 })
          .mockResolvedValueOnce({ nextOffset: 4 });
        if (failure === "commit") relay.mockRejectedValueOnce(error);
        else relay.mockResolvedValueOnce(emptyCommit);
      }
      const run = reply(done);
      const stream = withDashboardFiles(db, { ...input, attachments: [file] }, limits, run);
      await expect(stream.next()).rejects.toThrow(
        /^Could not prepare the file transfer\. The prompt was not sent\.$/,
      );
      expect(run).not.toHaveBeenCalled();
      expect(calls().at(-1)).toBe(failure === "begin" ? methods.begin : methods.release);
    },
  );

  it("reads only safe assistant basenames on an export-only turn and caps unique names", async () => {
    exportTurn().mockResolvedValueOnce(chunk("report.csv"));
    const run = reply(
      {
        type: "session_update",
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "[send:thought]" },
        },
      },
      {
        type: "session_update",
        update: {
          sessionUpdate: "user_message_chunk",
          content: { type: "text", text: "[send:user]" },
        },
      },
      { type: "note", text: "[send:note]" },
      message("[send:cross", "a"),
      message("message]", "b"),
      message("[send:..] [send:/tmp/s] [send:../x] [send:x\\y] [send:http://x] [send:a\nb]"),
      message("[Download report](sen"),
      message("d:report.csv) [send:excess]"),
      done,
    );
    const events = await Array.fromAsync(
      withDashboardFiles(db, input, { ...limits, maxFiles: 1 }, run),
    );
    expect(relay.mock.calls[0][3]).toMatchObject({ files: [] });
    expect(reads()).toEqual([expect.objectContaining({ path: "report.csv" })]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "note", text: expect.stringContaining("skipped") }),
    );
  });

  it.each([
    { data: "" },
    { data: "!" },
    { data: "YQ==" },
    { data: "YWJjZA==" },
    { data: "YWJk" },
    { offset: 1 },
    { name: "other" },
    { eof: false },
    { sizeBytes: 4 },
  ])("withholds corrupt exports, reports a note and preserves completion %#", async (bad) => {
    exportTurn().mockResolvedValueOnce({ ...chunk("f"), ...bad });
    const text = message("[send:f]");
    const run = reply(text, done);
    const events = await Array.fromAsync(
      withDashboardFiles(db, input, { ...limits, maxFileBytes: 3 }, run),
    );
    expect(events).toEqual([text, { type: "note", text: expect.stringContaining("f") }, done]);
    expect(run).toHaveBeenCalledOnce();
    expect(calls()).toEqual([methods.begin, methods.commit, methods.read, methods.release]);
  });

  it("continues after a failed read, enforcing the total budget without leaking native errors", async () => {
    exportTurn()
      .mockRejectedValueOnce(new Error("/private/out/missing"))
      .mockResolvedValueOnce(chunk("a"))
      .mockResolvedValueOnce(chunk("b"))
      .mockRejectedValueOnce(new Error("/private/release"));
    const run = reply(message("[send:missing][send:a][send:b]"), done);
    const events = await Array.fromAsync(
      withDashboardFiles(db, input, { ...limits, maxTotalBytes: 5 }, run),
    );
    expect(events.map(({ type }) => type)).toEqual([
      "session_update",
      "note",
      "session_update",
      "note",
      "turn_ended",
    ]);
    expect(JSON.stringify(events)).not.toContain("/private/");
    expect(run).toHaveBeenCalledOnce();
    expect(calls().at(-1)).toBe(methods.release);
  });

  it("waits for the native prompt finalizer before releasing on early viewer disconnect", async () => {
    exportTurn();
    const closing = Promise.withResolvers<void>();
    const settled = Promise.withResolvers<void>();
    async function* run() {
      try {
        yield message("[send:result]");
        yield done;
      } finally {
        closing.resolve();
        await settled.promise;
      }
    }
    const stream = withDashboardFiles(db, input, limits, run);
    await stream.next();
    const closed = stream.return(undefined);
    await closing.promise;
    expect(calls()).toEqual([methods.begin, methods.commit]);
    settled.resolve();
    await closed;
    expect(calls()).toEqual([methods.begin, methods.commit, methods.release]);
  });

  it.each(["cancel", "error"])(
    "releases on %s without attempting exports or retries",
    async (exit) => {
      exportTurn();
      const run = vi.fn(async function* (): AsyncGenerator<AgentSessionStreamEventVO> {
        yield message("[send:result]");
        if (exit === "error") throw new Error("/private/path");
        yield { type: "turn_ended", stopReason: "cancelled" };
      });
      const stream = withDashboardFiles(db, input, limits, run);
      await stream.next();
      if (exit === "error")
        await expect(stream.next()).rejects.toThrow(/^The agent turn was interrupted/);
      if (exit === "cancel")
        expect((await stream.next()).value).toMatchObject({ stopReason: "cancelled" });
      expect(calls()).toEqual([methods.begin, methods.commit, methods.release]);
      expect(run).toHaveBeenCalledOnce();
    },
  );
});
