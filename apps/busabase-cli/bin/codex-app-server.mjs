#!/usr/bin/env node
import { runCodexAppServerProxy } from "../dist/codex-app-server-proxy.js";

try {
  process.exitCode = await runCodexAppServerProxy();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Native Codex stop verification failed.");
  process.exitCode = 1;
}
