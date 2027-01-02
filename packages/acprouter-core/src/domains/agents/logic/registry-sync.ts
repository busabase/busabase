import type { AgentCatalogEntryVO } from "@acprouter/contract";
import { getHostedAgent, HOSTED_AGENTS } from "@acprouter/contract/types/hosted-agents";
import pinnedProtocolMatrix from "../registry/pinned-protocol-matrix.json";
import pinnedRegistry from "../registry/pinned-registry.json";

const REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const MATRIX_URL =
  "https://raw.githubusercontent.com/agentclientprotocol/registry/main/.protocol-matrix/latest.json";
const FETCH_TIMEOUT_MS = 3000;

/** Spawning is data, not per-agent code (spec §5.2) — this is that data's shape, verified against the live registry. */
export interface RegistryDistribution {
  npx?: { package: string; args?: string[]; env?: Record<string, string> };
  /** Per-platform release archives. Never downloaded here: see `resolvePinnedDistribution`. */
  binary?: Record<string, { cmd: string; args?: string[]; env?: Record<string, string> }>;
  uvx?: { package: string; args?: string[]; env?: Record<string, string> };
  /**
   * A bare binary the person at the machine installs and signs in to
   * themselves — no npm package, no downloadable archive (e.g. Antigravity's
   * `agy` CLI). Resolves to that binary via PATH, same as `npx`/`uvx` resolve
   * via their own package managers, just with nothing for acprouter to fetch.
   */
  pathBinary?: { command: string; args?: string[]; env?: Record<string, string> };
}

export interface RegistryAgentEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  distribution: RegistryDistribution;
}

export interface RegistryCapabilities {
  authMethods: string[];
  protocolVersion: number | null;
  loadSession: boolean;
  sessionResume: boolean;
}

interface RawRegistryFile {
  version: string;
  agents: RegistryAgentEntry[];
}

interface RawMatrixAgent {
  id: string;
  protocolVersion?: number | null;
  authMethods?: string[];
  capabilities?: { loadSession?: boolean; sessionResume?: boolean };
}

interface RawMatrixFile {
  agents: RawMatrixAgent[];
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`${url} responded ${response.status}`);
    return response;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Live-fetches the official registry, falling back to the committed pinned
 * snapshot (spec §6/§9 Phase 1) on any failure — network down, CDN outage,
 * or an air-gapped install. Never throws.
 */
export async function fetchRegistry(): Promise<{
  agents: RegistryAgentEntry[];
  source: "live" | "pinned";
}> {
  try {
    const response = await fetchWithTimeout(REGISTRY_URL, FETCH_TIMEOUT_MS);
    const data = (await response.json()) as RawRegistryFile;
    if (!Array.isArray(data.agents)) throw new Error("malformed registry response");
    return { agents: data.agents, source: "live" };
  } catch {
    return { agents: (pinnedRegistry as RawRegistryFile).agents, source: "pinned" };
  }
}

/**
 * Live-fetches the daily protocol-conformance matrix — the *only* source
 * for capability data; `registry.json` itself carries none (verified). Same
 * pinned-fallback posture as `fetchRegistry`.
 */
export async function fetchProtocolMatrix(): Promise<{
  byId: Map<string, RegistryCapabilities>;
  source: "live" | "pinned";
}> {
  const toMap = (agents: RawMatrixAgent[]): Map<string, RegistryCapabilities> => {
    const map = new Map<string, RegistryCapabilities>();
    for (const agent of agents) {
      map.set(agent.id, {
        authMethods: agent.authMethods ?? [],
        protocolVersion: agent.protocolVersion ?? null,
        loadSession: agent.capabilities?.loadSession ?? false,
        sessionResume: agent.capabilities?.sessionResume ?? false,
      });
    }
    return map;
  };

  try {
    const response = await fetchWithTimeout(MATRIX_URL, FETCH_TIMEOUT_MS);
    const data = (await response.json()) as RawMatrixFile;
    if (!Array.isArray(data.agents)) throw new Error("malformed matrix response");
    return { byId: toMap(data.agents), source: "live" };
  } catch {
    return { byId: toMap((pinnedProtocolMatrix as RawMatrixFile).agents), source: "pinned" };
  }
}

/**
 * Bridged agents with no counterpart in the official ACP community registry
 * (`pinned-registry.json` is a pinned *mirror* of that upstream source —
 * spec §6/§9 Phase 1 — and must not carry entries the next real sync didn't
 * put there). Antigravity's `agy` CLI isn't published to that registry; it
 * lives here instead, entirely local to acprouter, so it survives — and is
 * never contradicted by — a future live `fetchRegistry()` sync.
 */
const LOCAL_AGENT_ENTRIES: RegistryAgentEntry[] = [
  {
    id: "antigravity",
    name: "Antigravity",
    version: "unpinned",
    description: "Google's Antigravity agentic coding CLI, spoken over ACP.",
    distribution: { pathBinary: { command: "agy", args: ["acp"] } },
  },
  {
    id: "doubao",
    name: "Doubao",
    version: "unpinned",
    description: "ByteDance's Doubao (豆包) CLI, spoken over ACP. Needs version 2.38 or later.",
    distribution: { pathBinary: { command: "doubao", args: ["acp", "serve"] } },
  },
  {
    id: "kiro",
    name: "Kiro CLI",
    version: "unpinned",
    description: "AWS's Kiro agentic coding CLI, spoken over ACP.",
    distribution: { pathBinary: { command: "kiro-cli", args: ["acp"] } },
  },
];

/**
 * Where an installed CLI differs from the command inside the registry's own
 * release archive.
 *
 * Cursor refuses every session in a folder it has not been told to trust, and
 * asks for that in a terminal nobody has open here. The person already chose
 * to run Cursor in this folder, which is what the other agents go by too.
 */
const INSTALLED_CLI_OVERRIDES: Record<string, { command?: string; args?: string[] }> = {
  cursor: { args: ["acp", "--trust"] },
  poolside: { command: "pool" },
};

/** `./dist-package/cursor-agent` → `cursor-agent`: the name its installer puts on PATH. */
function installedCli(entry: RegistryAgentEntry): RegistryDistribution | null {
  const archive = entry.distribution.binary?.["linux-x86_64"];
  if (!archive) return null;
  const override = INSTALLED_CLI_OVERRIDES[entry.id];
  const command = override?.command ?? archive.cmd.split("/").pop();
  if (!command) return null;
  return {
    pathBinary: {
      command,
      args: override?.args ?? archive.args ?? [],
      ...(archive.env ? { env: archive.env } : {}),
    },
  };
}

/**
 * Registry-only spawning (spec §8.2), for `acprouter-cli` — never the
 * Router, which never spawns anything (spec §5.1/§5.2). Resolves ONLY
 * against the pinned JSON bundled into this package's own build, plus the
 * local-only entries above, unlike `fetchRegistry` above: the whole point of
 * this lookup is that it must not depend on, or be steerable through, a
 * network call at spawn time — a Router that could influence what "the
 * registry" says would defeat the invariant it exists to enforce.
 *
 * Agents the registry only ships as release archives resolve to the CLI the
 * person installed and signed in to themselves (`pathBinary`); this package
 * never downloads and runs an archive.
 */
export function resolvePinnedDistribution(registrySlug: string): RegistryDistribution | null {
  const local = LOCAL_AGENT_ENTRIES.find((a) => a.id === registrySlug);
  if (local) return local.distribution;
  const entry = (pinnedRegistry as RawRegistryFile).agents.find((a) => a.id === registrySlug);
  if (!entry) return null;
  if (entry.distribution.npx || entry.distribution.uvx) return entry.distribution;
  return installedCli(entry);
}

/**
 * Synchronous name lookup for a bridged registry slug — used by
 * `agents-logic.ts`'s `initialize`-`_meta` upsert (task #10), which needs a
 * human label right when a machine reports in and can't afford
 * `getAgentCatalog`'s network fetch (or its fallback latency) on that path.
 * Falls back to the raw slug for anything outside the bridged
 * entries rather than throwing — an unrecognized slug is still worth
 * recording with *some* label.
 */
export function displayNameForRegistrySlug(registrySlug: string): string {
  return getHostedAgent(registrySlug)?.name ?? registrySlug;
}

/**
 * The full catalog: every `HOSTED_AGENTS` entry, described by the synced
 * upstream registry or by `LOCAL_AGENT_ENTRIES`, plus Buda — which is
 * `remote-acp` and not eligible for official registry listing at all (no
 * URL-based `distribution` exists), so it stays a static entry rather than
 * something "synced".
 */
export async function getAgentCatalog(): Promise<AgentCatalogEntryVO[]> {
  const { agents, source } = await fetchRegistry();
  const bySlug = new Map(agents.map((a) => [a.id, a]));
  const localBySlug = new Map(LOCAL_AGENT_ENTRIES.map((a) => [a.id, a]));

  const bridged: AgentCatalogEntryVO[] = HOSTED_AGENTS.map(({ slug, name }) => {
    const local = localBySlug.get(slug);
    const entry = local ?? bySlug.get(slug);
    return {
      id: slug,
      name,
      description: entry?.description ?? "Spawned on the machine you connect.",
      kind: "bridged" as const,
      version: entry?.version ?? null,
      source: local ? "static" : source,
    };
  });

  const buda: AgentCatalogEntryVO = {
    id: "buda",
    name: "Buda",
    description: "Already reachable over ACP — no machine or process required.",
    kind: "remote-acp",
    version: null,
    source: "static",
  };

  return [...bridged, buda];
}
