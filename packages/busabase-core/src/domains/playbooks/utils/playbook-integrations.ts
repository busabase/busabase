/**
 * Integrations inside playbook discovery — the pure half.
 *
 * Two user-visible gaps this closes (spec `agent-playbook-discovery.md` §18):
 *
 * 1. The user asks "which bugs are still open this week?" without naming Linear.
 *    The team has Linear connected, but the agent only searched skills and
 *    prompts, so it said it could not reach it. `playbooks search` now returns
 *    the connected integrations that match the same phrasings, in a section of
 *    their own.
 * 2. A shared skill says "every Friday pull Linear progress into the weekly
 *    report". A teammate's agent follows it and fails halfway with a 409,
 *    because that teammate never connected Linear. A skill now declares what it
 *    needs (`metadata.integrations` in `SKILL.md`), and `playbooks get` checks it
 *    for THIS caller up front, with the connect step to take first.
 *
 * Everything here is pure: it works on the host's snapshot (see
 * `BusabaseContext.integrations`) and on declared names, so the real store, the
 * demo router and the tests share it. Matching follows the rest of playbooks:
 * case-insensitive substrings, no language understanding.
 */

import type {
  PlaybookIntegrationMatchField,
  PlaybookIntegrationSearchItemVO,
  PlaybookIntegrationsCoverage,
  PlaybookIntegrationsSnapshot,
  PlaybookIntegrationVO,
  PlaybookListIntegrationsVO,
  PlaybookListIntegrationVO,
  PlaybookRequiredIntegrationVO,
  PlaybookRequirementStatus,
  PlaybookSearchIntegrationsVO,
  PlaybookSearchResultVO,
} from "busabase-contract/contract/playbook-schemas";
import { PLAYBOOK_SEARCH_LIMITS } from "busabase-contract/contract/playbook-schemas";
import { AGENT_BRAND } from "../../../agent-brand";

/** What the host could tell us this time. */
export type IntegrationsRead =
  | { kind: "ok"; snapshot: PlaybookIntegrationsSnapshot }
  | { kind: "unsupported" }
  | { kind: "error"; message: string };

const UNSUPPORTED_MESSAGE =
  "This Busabase server has no Integrations (open source, Desktop, or a server from before them), so none were searched. An empty list here does not mean the user has nothing connected.";

const errorMessage = (detail: string) =>
  `Integrations could not be read just now (${detail}), so none were searched. That is not the same as "not connected": check with integrations list.`;

// ── Resolving a declared name ────────────────────────────────────────────────

const isUsable = (integration: PlaybookIntegrationVO) =>
  integration.status === "active" && integration.canCall;

/**
 * Does `integration` answer to the name a skill declared? A declared name is a
 * provider (`linear`) or an integration's own slug (`work-linear`, a server
 * connected by URL); a display name equal to it counts too ("Linear").
 */
export const integrationAnswersTo = (integration: PlaybookIntegrationVO, declared: string) =>
  integration.slug === declared ||
  integration.provider === declared ||
  integration.name.trim().toLowerCase() === declared;

/**
 * The connected integration a declared name resolves to for this caller: a
 * usable one first, then an active one, then any; personal before space (the
 * host lists personal first, the same order `integrations call` resolves in).
 */
export const resolveDeclaredIntegration = (
  declared: string,
  connected: readonly PlaybookIntegrationVO[],
): PlaybookIntegrationVO | null => {
  const matches = connected.filter((integration) => integrationAnswersTo(integration, declared));
  return (
    matches.find(isUsable) ??
    matches.find((integration) => integration.status === "active") ??
    matches[0] ??
    null
  );
};

const statusOf = (integration: PlaybookIntegrationVO): PlaybookRequirementStatus =>
  isUsable(integration) ? "ready" : "needs_attention";

const scopeArgs = (integration: PlaybookIntegrationVO) =>
  integration.scope === "space" ? ', scope "space"' : "";

const connectedHint = (integration: PlaybookIntegrationVO): string => {
  if (isUsable(integration)) {
    return `Ready: use it with integrations tools and integrations call, slug "${integration.slug}"${scopeArgs(integration)}.`;
  }
  if (integration.status !== "active") {
    const why = integration.statusMessage ?? `${integration.name} is ${integration.status}.`;
    return `${why} Do this before starting the skill, not halfway through it.`;
  }
  return integration.scope === "personal"
    ? `${integration.name} is connected, but this credential cannot call its tools: that needs a write-level or higher Agent key. Tell the user before starting the skill.`
    : `${integration.name} is connected for the space, but this credential cannot call its tools: that needs write access to the space and a write-level or higher Agent key. Tell the user before starting the skill.`;
};

const notConnectedHint = (declared: string, knownProvider: boolean): string =>
  knownProvider
    ? `Not connected for this credential. Before starting this skill, get a connect link (CLI \`${AGENT_BRAND.cliPackage} integrations connect --provider ${declared}\`, MCP \`integrations_connect\` with provider "${declared}"), give the user the link exactly as returned, and continue once they say it is done.`
    : `Not connected for this credential, and "${declared}" is not a ready-made integration. If the user connected it under another name, use that one; otherwise ask them for its MCP server URL and connect it (CLI \`${AGENT_BRAND.cliPackage} integrations connect --server-url <url>\`, MCP \`integrations_connect\` with serverUrl) before starting this skill.`;

const unknownHint = (declared: string, read: IntegrationsRead): string =>
  read.kind === "error"
    ? `Integrations could not be read just now, so ${declared} was not checked. Check with integrations list before starting the skill.`
    : `This Busabase server has no Integrations, so whether ${declared} is connected cannot be checked here. If a step needs it and you cannot reach it, tell the user instead of guessing.`;

/**
 * Each integration a skill declares, checked for this caller. Never creates a
 * connect link: this runs inside a read (`playbooks get`), and a read has no
 * side effects. The hint tells the agent to ask for one.
 */
export const resolveRequiredIntegrations = (
  declared: readonly string[],
  read: IntegrationsRead,
): PlaybookRequiredIntegrationVO[] =>
  declared.map((provider) => {
    if (read.kind !== "ok") {
      return {
        provider,
        name: provider,
        status: "unknown",
        integration: null,
        hint: unknownHint(provider, read),
      };
    }
    const { connected, catalog } = read.snapshot;
    const integration = resolveDeclaredIntegration(provider, connected);
    const preset = catalog.find((entry) => entry.provider === provider);
    if (integration) {
      return {
        provider,
        name: integration.name,
        status: statusOf(integration),
        integration,
        hint: connectedHint(integration),
      };
    }
    return {
      provider,
      name: preset?.name ?? provider,
      status: "not_connected",
      integration: null,
      hint: notConnectedHint(provider, Boolean(preset)),
    };
  });

/** The declared names that are not `ready`, for a search item's `missingIntegrations`. */
export const missingDeclaredIntegrations = (
  declared: readonly string[],
  snapshot: PlaybookIntegrationsSnapshot,
): string[] =>
  declared.filter((provider) => {
    const integration = resolveDeclaredIntegration(provider, snapshot.connected);
    return !integration || !isUsable(integration);
  });

// ── Search section ───────────────────────────────────────────────────────────

/**
 * Same idea as the playbook field weights: the identity fields (name, slug,
 * provider) are one group worth 3 however many of them hit — they usually all
 * say "linear" — and the catalog description is worth 1.
 */
const FIELD_GROUP: Record<PlaybookIntegrationMatchField, "identity" | "description"> = {
  name: "identity",
  slug: "identity",
  provider: "identity",
  description: "description",
};
const GROUP_WEIGHT = { identity: 3, description: 1 } as const;
const FIELD_ORDER: PlaybookIntegrationMatchField[] = ["name", "slug", "provider", "description"];

const fieldsOf = (integration: PlaybookIntegrationVO) =>
  [
    { name: "name" as const, text: integration.name },
    { name: "slug" as const, text: integration.slug },
    { name: "provider" as const, text: integration.provider },
    { name: "description" as const, text: integration.description },
  ].filter((field): field is { name: PlaybookIntegrationMatchField; text: string } =>
    Boolean(field.text),
  );

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Does a phrasing name this identity value as a whole word? "pull linear
 * progress" and "把linear进度" name `linear`; "nonlinear regression" does
 * not (only Latin letters and digits join a word, so CJK around it is a
 * boundary). Values under 3 characters never match this way.
 */
const namesIdentity = (query: string, value: string) =>
  value.length >= 3 && new RegExp(`(^|[^a-z0-9])${escapeRegExp(value)}($|[^a-z0-9])`).test(query);

/**
 * Connected integrations matching `queries` (already normalized: trimmed,
 * lowercased, de-duplicated). A field matches when it contains the phrasing,
 * like playbook items; an identity field (name, slug, provider) also matches
 * when the phrasing names it as a whole word ("pull linear progress"). Name,
 * slug and provider weigh 3, the catalog description 1 ("issues" finds
 * Linear), times the number of distinct phrasings that hit — the same scoring
 * idea as the playbook items. Empty `queries` (a browse) returns every
 * connected one, in the host's order.
 */
export const searchConnectedIntegrations = (
  queries: readonly string[],
  connected: readonly PlaybookIntegrationVO[],
  limit: number = PLAYBOOK_SEARCH_LIMITS.maxIntegrations,
): Omit<PlaybookSearchIntegrationsVO, "message"> => {
  const ranked = connected
    .map((integration, index) => {
      if (queries.length === 0) {
        return { integration, index, score: 1, matchedOn: [] as PlaybookIntegrationMatchField[] };
      }
      const fields = fieldsOf(integration).map((field) => ({
        ...field,
        text: field.text.toLowerCase(),
      }));
      const matched = new Set<PlaybookIntegrationMatchField>();
      let queriesHit = 0;
      for (const query of queries) {
        let hit = false;
        for (const field of fields) {
          if (
            field.text.includes(query) ||
            (FIELD_GROUP[field.name] === "identity" && namesIdentity(query, field.text))
          ) {
            hit = true;
            matched.add(field.name);
          }
        }
        if (hit) queriesHit += 1;
      }
      const groups = new Set([...matched].map((field) => FIELD_GROUP[field]));
      const weight = [...groups].reduce((sum, group) => sum + GROUP_WEIGHT[group], 0);
      return {
        integration,
        index,
        score: weight * queriesHit,
        matchedOn: FIELD_ORDER.filter((field) => matched.has(field)),
      };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const items = ranked.slice(0, limit).map(
    ({ integration, matchedOn }): PlaybookIntegrationSearchItemVO => ({
      ...integration,
      matchedOn,
    }),
  );
  return { items, total: ranked.length, truncated: ranked.length > items.length };
};

/** The `integrations` section plus its `coverage.integrations` value for one read. */
export const integrationsSearchSection = (
  queries: readonly string[],
  read: IntegrationsRead,
): { section: PlaybookSearchIntegrationsVO; coverage: PlaybookIntegrationsCoverage } => {
  if (read.kind === "unsupported") {
    return {
      section: { items: [], total: 0, truncated: false, message: UNSUPPORTED_MESSAGE },
      coverage: "unsupported",
    };
  }
  if (read.kind === "error") {
    return {
      section: { items: [], total: 0, truncated: false, message: errorMessage(read.message) },
      coverage: "error",
    };
  }
  return {
    section: searchConnectedIntegrations(queries, read.snapshot.connected),
    coverage: "searched",
  };
};

/**
 * Attach the integrations section (and, given each returned skill's declared
 * names, `missingIntegrations`) to a ranked search result.
 */
export const withSearchIntegrations = (
  result: PlaybookSearchResultVO,
  queries: readonly string[],
  read: IntegrationsRead,
  declaredBySkill: ReadonlyMap<string, readonly string[]> = new Map(),
): PlaybookSearchResultVO => {
  const { section, coverage } = integrationsSearchSection(queries, read);
  const items =
    read.kind === "ok"
      ? result.items.map((item) => {
          if (item.kind !== "skill") return item;
          const missing = missingDeclaredIntegrations(
            declaredBySkill.get(item.nodeId) ?? [],
            read.snapshot,
          );
          return missing.length > 0 ? { ...item, missingIntegrations: missing } : item;
        })
      : result.items;
  return {
    ...result,
    items,
    integrations: section,
    coverage: { ...result.coverage, integrations: coverage },
  };
};

// ── Playbooks page: the Integrations tab ─────────────────────────────────────

export interface DeclaringSkill {
  nodeId: string;
  nodeType: string;
  nodeSlug: string;
  name: string;
  path: string[];
  declared: readonly string[];
}

const compareSkills = (a: DeclaringSkill, b: DeclaringSkill) =>
  a.path.join("\u0000").localeCompare(b.path.join("\u0000")) || a.name.localeCompare(b.name);

const skillRef = ({ nodeId, nodeType, nodeSlug, name, path }: DeclaringSkill) => ({
  nodeId,
  nodeType,
  nodeSlug,
  name,
  path,
});

/**
 * The Integrations tab: every integration the viewer can see (with the skills
 * that declare it), then every integration skills declare that the viewer has
 * not connected — the ones a teammate's skill would fail on.
 */
export const assembleListIntegrations = (
  snapshot: PlaybookIntegrationsSnapshot,
  skills: readonly DeclaringSkill[],
): PlaybookListIntegrationsVO => {
  const sortedSkills = [...skills].sort(compareSkills);
  const connectedRows: PlaybookListIntegrationVO[] = snapshot.connected.map((integration) => ({
    key: `${integration.scope}:${integration.slug}`,
    provider: integration.provider ?? integration.slug,
    name: integration.name,
    status: statusOf(integration),
    integration,
    skills: sortedSkills
      .filter((skill) =>
        skill.declared.some((declared) => integrationAnswersTo(integration, declared)),
      )
      .map(skillRef),
  }));

  const missing = new Map<string, DeclaringSkill[]>();
  for (const skill of sortedSkills) {
    for (const declared of skill.declared) {
      if (resolveDeclaredIntegration(declared, snapshot.connected)) continue;
      const list = missing.get(declared) ?? [];
      if (!list.includes(skill)) list.push(skill);
      missing.set(declared, list);
    }
  }
  const missingRows: PlaybookListIntegrationVO[] = [...missing.entries()]
    .map(([provider, declaring]) => ({
      key: `missing:${provider}`,
      provider,
      name: snapshot.catalog.find((entry) => entry.provider === provider)?.name ?? provider,
      status: "not_connected" as const,
      integration: null,
      skills: declaring.map(skillRef),
    }))
    .sort((a, b) => b.skills.length - a.skills.length || a.name.localeCompare(b.name));

  return { items: [...connectedRows, ...missingRows], settingsUrls: snapshot.settingsUrls };
};
