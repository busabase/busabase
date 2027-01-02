import {
  BeginChannelFilesInputSchema,
  BeginChannelFilesOutputSchema,
  CHANNEL_FILE_METHODS,
  ChannelFilesScopeSchema,
  CommitChannelFilesOutputSchema,
  ReadChannelFileInputSchema,
  ReadChannelFileOutputSchema,
  ReleaseChannelFilesOutputSchema,
  WriteChannelFileInputSchema,
  WriteChannelFileOutputSchema,
} from "@acprouter/contract";
import { ORPCError } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import type { Database } from "../../../db";
import { acprouterAgentSessions } from "../schema/agent-sessions";
import { getAgentById } from "./agents-logic";
import { getMachineBridge, isMachineSessionBound } from "./machine-bridge-registry";
import { getSessionChannelFiles } from "./session-channel-files-registry";

export type ChannelFileMethod = (typeof CHANNEL_FILE_METHODS)[keyof typeof CHANNEL_FILE_METHODS];

/** File bytes go directly to the current session source, never into the ordinary event journal. */
export async function relayChannelFileRequest(
  db: Database,
  agentId: string,
  method: ChannelFileMethod,
  raw: unknown,
) {
  const inputSchema =
    method === CHANNEL_FILE_METHODS.begin
      ? BeginChannelFilesInputSchema
      : method === CHANNEL_FILE_METHODS.write
        ? WriteChannelFileInputSchema
        : method === CHANNEL_FILE_METHODS.read
          ? ReadChannelFileInputSchema
          : ChannelFilesScopeSchema;
  const params = inputSchema.parse(raw);
  const agent = await getAgentById(db, agentId);
  const [session] = await db
    .select({ status: acprouterAgentSessions.status })
    .from(acprouterAgentSessions)
    .where(
      and(
        eq(acprouterAgentSessions.id, params.sessionId),
        eq(acprouterAgentSessions.agentId, agentId),
      ),
    )
    .limit(1);
  if (!agent || !session || session.status === "ended")
    throw new ORPCError("NOT_FOUND", { message: "Session is unavailable for this Agent." });
  const bridge = agent.machineId ? getMachineBridge(agent.machineId) : undefined;
  if (
    !agent.machineId ||
    !bridge ||
    !isMachineSessionBound(agent.machineId, bridge.connection, params.sessionId) ||
    !getSessionChannelFiles(params.sessionId, bridge.connection)
  )
    throw new ORPCError("PRECONDITION_FAILED", {
      message:
        "CHANNEL_FILES_UNSUPPORTED: reload the session with an updated, supported CLI host before sending files.",
    });
  const result = await bridge.connection.agent.request(method, params);
  if (getMachineBridge(agent.machineId)?.connection !== bridge.connection)
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "CHANNEL_FILES_SOURCE_CHANGED: the host connection changed during transfer.",
    });
  const outputSchema =
    method === CHANNEL_FILE_METHODS.begin
      ? BeginChannelFilesOutputSchema
      : method === CHANNEL_FILE_METHODS.write
        ? WriteChannelFileOutputSchema
        : method === CHANNEL_FILE_METHODS.commit
          ? CommitChannelFilesOutputSchema
          : method === CHANNEL_FILE_METHODS.read
            ? ReadChannelFileOutputSchema
            : ReleaseChannelFilesOutputSchema;
  return outputSchema.parse(result);
}
