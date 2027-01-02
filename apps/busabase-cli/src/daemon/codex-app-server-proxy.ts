// Entry for `bin/codex-app-server.mjs`. The ACP host reused from ACP Router's
// CLI (`@acprouter/cli`) launches Codex through this proxy so a stopped turn
// ends its own terminal commands; the bundled connector must ship it too.
export { runCodexAppServerProxy } from "@acprouter/cli/codex-app-server-proxy";
