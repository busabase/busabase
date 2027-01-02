import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_WORKSPACE_GUIDE_FILES,
  AGENT_WORKSPACE_GUIDE_HEADING,
  buildAgentWorkspaceGuide,
} from "busabase-core/domains/agents/logic/agent-workspace-guide";
import { defaultFolder } from "./store.js";

/**
 * Tells an agent where it is: the folder is empty on purpose, and the data is in Busabase.
 * Only in the folder `daemon start` made for this. A folder the person chose is their project,
 * and a file there that is not ours is left alone.
 */
export function writeFolderGuide(folder: string, servers: readonly string[]): void {
  if (folder !== defaultFolder()) return;
  // With several, an agent cannot tell which one its conversation belongs to.
  const guide = buildAgentWorkspaceGuide(null, servers.length === 1 ? { webUrl: servers[0] } : {});
  for (const name of AGENT_WORKSPACE_GUIDE_FILES) {
    const path = join(folder, name);
    const current = readText(path);
    if (current === guide || (current && !current.startsWith(AGENT_WORKSPACE_GUIDE_HEADING)))
      continue;
    writeFileSync(path, guide);
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
