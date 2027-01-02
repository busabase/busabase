import { createHash, randomUUID } from "node:crypto";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const input = createInterface({ input: process.stdin });
input.on("line", async (line) => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  try {
    if (request.method === "initialize") {
      send({
        id: request.id,
        result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] },
      });
    } else if (request.method === "session/new") {
      send({ id: request.id, result: { sessionId: randomUUID() } });
    } else if (request.method === "session/load") {
      send({ id: request.id, result: {} });
    } else if (request.method === "session/prompt") {
      await appendFile(
        path.join(process.cwd(), ".file-agent-events.jsonl"),
        `${JSON.stringify(request)}\n`,
      );
      const text = request.params.prompt
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      let answer = "PONG";
      if (text.startsWith("DASHBOARD_FILES_TEST")) {
        const { inputs, outputDirectory } = JSON.parse(text.split("\n").at(-1));
        const bytes = inputs.length ? await readFile(inputs[0].path) : Buffer.from("export");
        await writeFile(path.join(outputDirectory, "copy.bin"), bytes);
        send({
          method: "session/update",
          params: {
            sessionId: request.params.sessionId,
            update: { sessionUpdate: "session_info_update", title: text },
          },
        });
        answer = "[send:copy.bin]";
      } else if (text.startsWith("CHANNEL_FILES_TEST:")) {
        const details = JSON.parse(text.slice("CHANNEL_FILES_TEST:".length));
        const bytes = await readFile(details.input);
        await writeFile(path.join(details.output, "copy.bin"), bytes);
        answer = `${createHash("sha256").update(bytes).digest("hex")} [send:copy.bin]`;
      }
      send({
        method: "session/update",
        params: {
          sessionId: request.params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } },
        },
      });
      send({ id: request.id, result: { stopReason: "end_turn" } });
    } else {
      send({ id: request.id, error: { code: -32601, message: "Method not found" } });
    }
  } catch {
    send({ id: request.id, error: { code: -32603, message: "Fixture operation failed" } });
  }
});
